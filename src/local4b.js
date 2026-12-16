const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {pipeline} = require('node:stream/promises');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');

const MODEL = 'qwen3.5:4b';
const GGUF = 'Qwen3.5-4B-Q4_K_M.gguf';
const SOURCE = 'https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/main/' + GGUF;
const DIGEST = '00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4';
const VISION='mmproj-F16.gguf';
const VISION_HASH='cd88edcf8d031894960bb0c9c5b9b7e1fea6ebee02b9f7ce925a00d12891f864';
const visionFile=dir=>path.join(MODEL_DIR(dir),VISION);
const SYSTEM = 'You are Raiku, a local text-only assistant. Answer the current message directly and briefly. You have no access to prior conversation, screens, files, commands, web or desktop controls. Never claim that you performed actions or accessed this device. Ask for any missing context.';
const MODEL_DIR = dir => path.join(dir, 'models');
const modelFile = dir => path.join(MODEL_DIR(dir), GGUF);
const endpoint = 'http://127.0.0.1:11434/api/';
const setupHint = 'Open the Raiku tray menu and choose Set up local 4B.';
const integrity = require('./modelIntegrity');

function findRuntime() {
  const name = process.platform === 'win32' ? 'llama-completion.exe' : 'llama-completion';
  const roots = (process.env.PATH || '').split(path.delimiter).filter(p=>path.isAbsolute(p));
  if (process.platform === 'win32') {
    const root = path.resolve(path.parse(process.env.SystemRoot || 'C:\\Windows').root,'Nori','engine');
    try {
      const names = fs.readdirSync(root).filter(s=>/^llama-cpp-b\d+$/.test(s)).sort((a,b)=>Number(b.slice(11))-Number(a.slice(11)));
      for(const dir of names) roots.push(path.join(root,dir,'bin'));
    } catch {}
  } else roots.push('/opt/homebrew/bin','/usr/local/bin','/usr/bin');
  const choices = roots.map(root=>path.join(root,name));
  const override=process.env.RAIKU_LLAMA_COMPLETION;
  if (override && path.isAbsolute(override)) choices.unshift(override);
  return choices.find(p=>{try {fs.accessSync(p,fs.constants.X_OK);return fs.statSync(p).isFile();} catch {return false;}});
}
function verifyModel(file, signal, digest=DIGEST, progress) {
  return integrity.verify(file,signal,digest,()=>progress?.(digest===VISION_HASH?'Checking vision adapter…':'Checking Qwen3.5 4B…'));
}

// Used only for skipping a long cloud retry. An untested installation still
// gets normal fallback if Claude fails, including the full verification step.
function hasVerifiedVision(dir) {
  if (!integrity.isVerified(modelFile(dir),DIGEST) || !integrity.isVerified(visionFile(dir),VISION_HASH)) return false;
  const exe=findRuntime();
  if (!exe) return false;
  try {
    fs.accessSync(visionRuntime(exe),fs.constants.X_OK);
    return fs.statSync(visionRuntime(exe)).isFile();
  } catch { return false; }
}

async function download(dir, signal, progress, request=fetch, vision=false) {
  const dest=vision ? visionFile(dir) : modelFile(dir);
  const digest=vision ? VISION_HASH : DIGEST;
  if(fs.existsSync(dest)) return verifyModel(dest,signal,digest,progress);
  await fs.promises.mkdir(MODEL_DIR(dir),{recursive:true});
  const tmp=dest+'.'+crypto.randomUUID()+'.part';
  const response=await request(vision ? new URL(VISION,SOURCE).href : SOURCE,{signal});
  if(!response.ok || !response.body || !response.url.startsWith('https://')) throw Error('Could not download Qwen3.5 4B from Hugging Face.');
  const hash=crypto.createHash('sha256');
  let count=0, last=-1;
  try {
    await pipeline(response.body, async function* (stream) {
      for await (const chunk of stream) {
        count+=chunk.length;
        if(count>(vision?700000000:3000000000)) throw Error('Unexpected model size.');
        hash.update(chunk);
        if(Math.floor(count/100000000)>last){
          last=Math.floor(count/100000000);
          progress((vision?'Downloading vision adapter (':'Downloading Qwen3.5 4B (')+(count/1e9).toFixed(1)+' GB of '+(vision?'0.67':'2.74')+' GB)');
        }
        yield chunk;
      }
    },fs.createWriteStream(tmp,{flags:'wx',mode:0o600}),{signal});
    if(hash.digest('hex')!==digest) throw Error('The 4B download failed its SHA-256 check. Retry setup.');
    signal.throwIfAborted();
    await fs.promises.rename(tmp,dest);
  } finally {await fs.promises.rm(tmp,{force:true});}
}

async function nativeChat(exe,model,text,signal,execute=promisify(execFile),{system=SYSTEM,format,images=[],projector}={}) {
  signal.throwIfAborted();
  const tmp=await fs.promises.mkdtemp(path.join(os.tmpdir(),'raiku-local-'));
  const file=path.join(tmp,'input.txt');
  try {
    // b13084's llama-completion can crash rendering Qwen3.5's Jinja template.
    // Render the pinned text-only model's single turn here. Keep control tokens
    // out of user content and close the empty thinking block before generation.
    const user = text.replaceAll('<|', '< |');
    const prompt = '<|im_start|>system\n'+system+'<|im_end|>\n'+
      '<|im_start|>user\n'+user+'<|im_end|>\n'+
      '<|im_start|>assistant\n<think>\n\n</think>\n\n';
    const vision=images.length>0;
    await fs.promises.writeFile(file,vision?user:prompt,{flag:'wx',mode:0o600});
    const args=['-m',model,'--offline','--no-conversation',
      '--no-display-prompt','--no-escape','--simple-io','--color','off','--no-warmup','--no-perf',
      '-c','8192','-n','1024','-f',file];
    if (vision) {
      exe=visionRuntime(exe);
      args.splice(3,args.length-3,'--mmproj',projector,'--no-warmup','--no-perf','-c','16384','-n','1280',
        '--image-max-tokens',String(Math.floor(2304/images.length)),'-sys',system,'-f',file);
      for(const [i,jpeg] of images.entries()){
        const frame=path.join(tmp,i+'.jpg');
        await fs.promises.writeFile(frame,jpeg,{flag:'wx',mode:0o600});
        args.push('--image',frame);
      }
    }
    if (format) args.push('--temp','0.1','--json-schema',JSON.stringify(format));
    signal.throwIfAborted();
    const {stdout}=await execute(exe,args,{windowsHide:true,signal,timeout:120000,maxBuffer:4*1024*1024,encoding:'utf8'});
    signal.throwIfAborted();
    return String(stdout).replace(/\s*\[end of text\]\s*$/i,'').trim();
  } catch(err) {
    signal.throwIfAborted();
    throw Error('Local generation failed. Check the llama.cpp version and available memory.');
  } finally {
    await Promise.all(images.map((_,i)=>fs.promises.rm(path.join(tmp,i+'.jpg'),{force:true})));
    await fs.promises.rm(file,{force:true});
    await fs.promises.rmdir(tmp);
  }
}

async function ollama(route,body,signal,request) {
  const res=await request(endpoint+route,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    signal,redirect:'error',credentials:'omit'
  });
  if(!res.ok)throw Error('Ollama returned '+res.status+'. '+setupHint);
  const data=await res.json();
  if(data.error) throw Error('Ollama could not run Qwen3.5 4B. '+setupHint);
  return data;
}
function visionRuntime(exe){
  return path.join(path.dirname(exe),process.platform==='win32'?'llama-mtmd-cli.exe':'llama-mtmd-cli');
}
async function setup({dir,signal,progress,vision=false}, {runtime=findRuntime(),request=fetch}={}) {
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(3600000)]);
  if(runtime) {
    await download(dir,deadline,progress,request);
    if(vision) {
      if(!fs.existsSync(visionRuntime(runtime))) throw Error('Install llama-mtmd-cli alongside llama-completion for screen and image support.');
      await download(dir,deadline,progress,request,true);
    }
    return;
  }
  progress('Requesting Qwen3.5 4B from local Ollama...');
  try {
    const result=await ollama('pull',{model:MODEL,stream:false},deadline,request);
    if(result.status!=='success') throw Error('Incomplete download');
  } catch {
    signal.throwIfAborted();
    throw Error('Install llama.cpp with llama-completion, or start Ollama and pull qwen3.5:4b, then retry.');
  }
}
async function localChat({text,dir,signal},{runtime=findRuntime(),request=fetch,execute}={}) {
  signal.throwIfAborted();
  if (Buffer.byteLength(text,'utf8')>7000) throw Error('Use a shorter message for local 4B chat.');
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(135000)]);
  let reply;
  if (runtime && fs.existsSync(modelFile(dir))) {
    await verifyModel(modelFile(dir),deadline);
    reply=await nativeChat(runtime,modelFile(dir),text,deadline,execute);
  } else {
    try {
      const data=await ollama('chat',{model:MODEL,stream:false,think:false,keep_alive:'3m',
        messages:[{role:'system',content:SYSTEM},{role:'user',content:text}],
        options:{num_ctx:8192,num_predict:1024}},deadline,request);
      if (data.model!==MODEL || data.done!==true || data.message?.tool_calls?.length) throw Error('Unexpected model response.');
      reply=data.message?.content;
    } catch {
      signal.throwIfAborted();
      throw Error('Local Qwen3.5 4B is unavailable. '+setupHint);
    }
  }
  signal.throwIfAborted();
  if(typeof reply!=='string' || !reply.trim())throw Error('The local 4B model returned an empty reply.');
  return reply.trim();
}

// The caller only supplies structured requests. This layer never dispatches actions.
async function structured({text,system,images=[],format,signal,dir,progress},{runtime=findRuntime(),request=fetch,execute}={}) {
  signal.throwIfAborted();
  if (images.length>4 || images.some(b=>!Buffer.isBuffer(b)||!b.length||b.length>12e6)) throw Error('Invalid local image batch.');
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(135000)]);
  const file=modelFile(dir);
  const generating=()=>progress?.(images.length?'Qwen 4B · Reading images…':'Qwen 4B · Thinking…');
  let result;
  if(runtime && fs.existsSync(file)){
    const projector=visionFile(dir);
    if(images.length && (!fs.existsSync(projector)||!fs.existsSync(visionRuntime(runtime)))) throw Error('Local vision needs llama-mtmd-cli and the Qwen vision adapter. '+setupHint);
    await verifyModel(file,deadline,DIGEST,progress);
    if(images.length) await verifyModel(projector,deadline,VISION_HASH,progress);
    deadline.throwIfAborted();
    generating();
    result=await nativeChat(runtime,file,text,deadline,execute,{system,images,format,projector});
  }else{
    generating();
    const user={role:'user',content:text};
    if(images.length)user.images=images.map(b=>b.toString('base64'));
    const data=await ollama('chat',{model:MODEL,stream:false,think:false,keep_alive:'3m',format,
      messages:[{role:'system',content:system},user],options:{num_ctx:16384,num_predict:1280,temperature:0.1}},deadline,request)
      .catch(()=>{signal.throwIfAborted();throw Error('Local Qwen3.5 4B is unavailable. '+setupHint);});
    if(data.model!==MODEL || data.done!==true || data.message?.tool_calls?.length)throw Error('Invalid response from local Ollama.');
    result=data.message?.content;
  }
  signal.throwIfAborted();
  try {return JSON.parse(result);}catch {throw Error('Qwen did not return a complete response. Try a shorter request.');}
}
module.exports={localChat,structured,setup,findRuntime,modelFile,visionFile,visionRuntime,nativeChat,download,hasVerifiedVision,MODEL,DIGEST,VISION_HASH};

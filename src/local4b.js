// Foreground text replies only. This module doesn't receive the Claude session,
// screenshots, approval handlers, agent tools, or the contents of memory.md.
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
const SYSTEM = 'You are Raiku, a local text-only assistant. Answer the current message directly and briefly. You have no access to prior conversation, screens, files, commands, web or desktop controls. Never claim that you performed actions or accessed this device. Ask for any missing context.';
const MODEL_DIR = dir => path.join(dir, 'models');
const modelFile = dir => path.join(MODEL_DIR(dir), GGUF);
const endpoint = 'http://127.0.0.1:11434/api/';
const setupHint = 'Open the Raiku tray menu and choose Set up local 4B.';
let checked;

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
async function verifyModel(file, signal) {
  signal.throwIfAborted();
  const stat = await fs.promises.lstat(file);
  const key = [file,stat.size,stat.mtimeMs,stat.ctimeMs].join('|');
  if (checked === key) return;
  if (!stat.isFile()) throw Error('Expected a local GGUF file.');
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file,{signal})) hash.update(chunk);
  if (hash.digest('hex') !== DIGEST) throw Error('The local 4B model failed verification. Move it out of the models folder and run setup again.');
  checked=key;
}

async function download(dir, signal, progress, request=fetch) {
  const dest=modelFile(dir);
  if(fs.existsSync(dest)) return verifyModel(dest,signal);
  await fs.promises.mkdir(MODEL_DIR(dir),{recursive:true});
  const tmp=dest+'.'+crypto.randomUUID()+'.part';
  const response=await request(SOURCE,{signal});
  if(!response.ok || !response.body || !response.url.startsWith('https://')) throw Error('Could not download Qwen3.5 4B from Hugging Face.');
  const hash=crypto.createHash('sha256');
  let count=0, last=-1;
  try {
    await pipeline(response.body, async function* (stream) {
      for await (const chunk of stream) {
        count+=chunk.length;
        if(count>3000000000) throw Error('Unexpected model size.');
        hash.update(chunk);
        if(Math.floor(count/100000000)>last){
          last=Math.floor(count/100000000);
          progress('Downloading Qwen3.5 4B ('+(count/1e9).toFixed(1)+' GB of 2.74 GB)');
        }
        yield chunk;
      }
    },fs.createWriteStream(tmp,{flags:'wx',mode:0o600}),{signal});
    if(hash.digest('hex')!==DIGEST) throw Error('The 4B download failed its SHA-256 check. Retry setup.');
    signal.throwIfAborted();
    await fs.promises.rename(tmp,dest);
  } finally {await fs.promises.rm(tmp,{force:true});}
}

async function nativeChat(exe,model,text,signal,execute=promisify(execFile)) {
  signal.throwIfAborted();
  const tmp=await fs.promises.mkdtemp(path.join(os.tmpdir(),'raiku-local-'));
  const file=path.join(tmp,'input.txt');
  try {
    // b13084's llama-completion can crash rendering Qwen3.5's Jinja template.
    // Render the pinned text-only model's single turn here. Keep control tokens
    // out of user content and close the empty thinking block before generation.
    const user = text.replaceAll('<|', '< |');
    const prompt = '<|im_start|>system\n'+SYSTEM+'<|im_end|>\n'+
      '<|im_start|>user\n'+user+'<|im_end|>\n'+
      '<|im_start|>assistant\n<think>\n\n</think>\n\n';
    await fs.promises.writeFile(file,prompt,{flag:'wx',mode:0o600});
    const args=['-m',model,'--offline','--no-conversation',
      '--no-display-prompt','--no-escape','--simple-io','--color','off','--no-warmup','--no-perf',
      '-c','8192','-n','1024','-f',file];
    const {stdout}=await execute(exe,args,{windowsHide:true,signal,timeout:120000,maxBuffer:4*1024*1024,encoding:'utf8'});
    signal.throwIfAborted();
    return String(stdout).replace(/\s*\[end of text\]\s*$/i,'').trim();
  } catch(err) {
    signal.throwIfAborted();
    throw Error('Local generation failed. Check the llama.cpp version and available memory.');
  } finally {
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
async function setup({dir,signal,progress}, {runtime=findRuntime(),request=fetch}={}) {
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(3600000)]);
  if(runtime) {
    await download(dir,deadline,progress,request);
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
module.exports={localChat,setup,findRuntime,modelFile,nativeChat,download,MODEL,DIGEST};

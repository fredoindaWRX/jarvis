const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {verify,isVerified} = require('../src/modelIntegrity');
const {hasVerifiedVision,structured,MODEL} = require('../src/local4b');

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'raiku-hash-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'model.gguf');
  const bytes=Buffer.alloc(3*1024*1024+257,23);
  bytes.write('last block',bytes.length-10);
  const digest=createHash('sha256').update(bytes).digest('hex');
  fs.writeFileSync(file,bytes);
  const controller=new AbortController();
  return {dir,file,bytes,digest,controller,signal:controller.signal};
}

test('hashes the last partial block, remembers only unchanged files, and rejects same-size replacement',async t=>{
  const {dir,file,bytes,digest,signal}=fixture(t);
  let reads=0;
  const check=()=>verify(file,signal,digest,()=>reads++);
  assert.equal(hasVerifiedVision(dir),false);
  await check();
  await check();
  assert.equal(reads,1);
  assert.ok(isVerified(file,digest));
  const original=fs.statSync(file);
  fs.renameSync(file,file+'.old');
  bytes[bytes.length-1]^=1;
  fs.writeFileSync(file,bytes);
  fs.utimesSync(file,original.atime,original.mtime);
  assert.ok(!isVerified(file,digest));
  await assert.rejects(check(),/failed verification/);
  assert.equal(reads,2);
  fs.unlinkSync(file);
  assert.equal(isVerified(file,digest),false);
});

test('a change between stat and open never primes the verified cache',async t=>{
  const {file,bytes,digest,signal}=fixture(t);
  await assert.rejects(verify(file,signal,digest,()=>{
    fs.renameSync(file,file+'.old');
    fs.writeFileSync(file,bytes);
  }),/changed during verification/);
  assert.ok(!isVerified(file,digest));
});

test('cancel while hashing releases the reader, leaves no cache entry and allows a clean retry',async t=>{
  const {file,digest,controller,signal}=fixture(t);
  const open=fs.promises.open.bind(fs.promises);
  let reads=0,closed=false;
  const mock=t.mock.method(fs.promises,'open',async (...args)=>{
    const handle=await open(...args);
    return {
      stat:opts=>handle.stat(opts),
      read:async b=>{const result=await handle.read(b); if(++reads===2)controller.abort();return result;},
      close:async()=>{await handle.close();closed=true;}
    };
  });
  await assert.rejects(verify(file,signal,digest),{name:'AbortError'});
  mock.mock.restore();
  assert.equal(reads,2);
  assert.ok(closed);
  assert.ok(!isVerified(file,digest));
  await verify(file,new AbortController().signal,digest);
  assert.ok(isVerified(file,digest));
  await assert.rejects(verify(file,signal,digest),{name:'AbortError'});
});

test('structured Ollama calls show the correct transient stage without changing chat output',async t=>{
  const {dir,signal}=fixture(t);
  const stages=[];
  const request=async()=>({ok:true,json:async()=>({model:MODEL,done:true,message:{content:'{"answer":"7"}'}})});
  for(const images of [[],[Buffer.from('test')]]) {
    const result=await structured({dir,signal,images,text:'3+4',system:'test',progress:text=>stages.push(text)},{runtime:null,request});
    assert.deepEqual(result,{answer:'7'});
  }
  assert.equal(stages.length,2);
  assert.match(stages[0],/Thinking/);
  assert.match(stages[1],/Reading images/);
});

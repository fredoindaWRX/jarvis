// Offline end-to-end fallback check. The only approved tool returns a fixed
// test image. No desktop capture, real Claude request or model download.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const model = require('../src/local4b');
const agent = require('../src/agent');
// Keep the production tool schemas but never initialize Electron media IPC
// or native input on a benchmark run in plain Node.
for (const name of ['../src/video','../src/hands']) {
  require.cache[require.resolve(name)] = {loaded:true, exports:{}};
}
const tools = require('../src/tools');

const root = process.platform === 'win32' ? process.env.APPDATA :
  process.platform === 'darwin' ? path.join(os.homedir(),'Library','Application Support') :
    process.env.XDG_CONFIG_HOME || path.join(os.homedir(),'.config');
const dir = path.resolve(process.argv[2] || path.join(root,'Raiku'));
const sample = fs.readFileSync(path.join(__dirname,'../docs/panel.png'));
const now = () => performance.now();
const median = values => values.slice().sort((a,b)=>a-b)[Math.floor(values.length/2)];
const offline = async () => { throw Error('Unexpected network request during benchmark.'); };
const sdk = {
  tool:()=>({}), createSdkMcpServer:()=>({}),
  async *query() {
    yield {type:'result', is_error:true, subtype:'error_during_execution', terminal_reason:'five_hour_line_reached'};
  }
};

async function main() {
  const runtime = model.findRuntime();
  if (!runtime || !fs.existsSync(model.modelFile(dir)) || !fs.existsSync(model.visionFile(dir))) {
    throw Error('Set up both native Qwen files first, then specify the Raiku profile folder if needed.');
  }
  global.fetch = offline;
  const start = now();
  await model.setup({dir,signal:new AbortController().signal,vision:true,progress:()=>{}},{runtime,request:offline});
  console.log('Verified both local files in %d ms',Math.round(now()-start));
  const approvals=[],totals=[];
  for (let i=1;i<=3;i++) {
    const events=[];
    let captures=0,approval;
    const turn=now();
    await agent.chat({
      text:'Take a screenshot and tell me the name at the top left.',
      imageJpeg:sample, memoryFile:path.join(dir,'benchmark-unused.md'),
      learned:{dir:path.join(dir,'skills'),list:[]}, localHistory:[], alwaysAllow:[],
      enableFallback:true, abortController:new AbortController(),
      toolDefs:tools.build({ensureActive(){},look:async()=>{
        captures++;
        return {jpeg:sample,width:420,height:620,screen:1,screens:1};
      }}),
      askPermission:async name=>{
        assert.equal(name,'local:screenshot');
        assert.equal(approval,undefined);
        approval=now()-turn;
        return 'allow';
      },
      emit:event=>events.push(event)
    },{sdk});
    const total=now()-turn;
    assert.equal(captures,1);
    assert.equal(events.at(-1).type,'text');
    assert.match(events.at(-1).text,/raiku/i);
    approvals.push(approval);
    totals.push(total);
    console.log('Run %d    approval %d ms    reply %d ms',i,Math.round(approval),Math.round(total));
  }
  console.log('Median   approval %d ms    reply %d ms',Math.round(median(approvals)),Math.round(median(totals)));
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});

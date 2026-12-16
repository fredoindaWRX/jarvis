// Alternative per-user setup for machines whose NSIS compiler cannot run.
// Uses the completed electron-builder x64 package in release/.
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {manifest, checksum} = require('../../src/updates');
const {name,version} = require('../../package.json');

async function main(){
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('This setup is for Windows x64.');
  const dir = path.resolve(__dirname,'../../release');
  const archive = path.join(dir,name+'-'+version+'-x64.nsis.7z');
  const app = path.join(dir,'win-unpacked');
  const files = fs.readdirSync(app,{recursive:true}).filter(f=>fs.statSync(path.join(app,f)).isFile());
  const hashes = [];
  for (const file of files.sort()) hashes.push(await checksum(path.join(app,file))+'  '+file);
  if (!files.includes('Raiku.exe') || !files.includes('resources\\app.asar')) throw Error('Raiku package missing.');
  fs.writeFileSync(path.join(dir,'files.sha256'),hashes.join('\n')+'\n');
  const cs='[assembly:System.Reflection.AssemblyVersion("'+version+'.0")]\ninternal static class BuildInfo { public const string SHA256 = "' + await checksum(archive) + '"; }\n';
  fs.writeFileSync(path.join(dir,'Version.cs'),cs);
  const file = path.join(dir,'Raiku-Setup-'+version+'.exe');
  const compiler = path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  const run=(exe,args)=>{
    const result = spawnSync(exe,args,{windowsHide:true,stdio:'inherit',cwd:dir});
    if(result.error)throw result.error;
    if(result.status!==0)throw Error(path.basename(exe)+' failed with '+result.status);
  };
  run(compiler,['/nologo','/optimize+','/platform:x64','/target:winexe','/codepage:65001','/r:System.Windows.Forms.dll','/r:System.Drawing.dll','/r:Microsoft.CSharp.dll',
    '/win32icon:.icon-ico\\icon.ico','/resource:'+archive+',Raiku.Archive','/resource:files.sha256,Raiku.Files','/out:'+file,'Version.cs',path.join(__dirname,'Setup.cs')]);
  console.log('Verifying '+files.length+' files with the compiled setup...');
  run(file,['--verify']);
  console.log(await manifest(dir,version));
}
main().catch(e=>{console.error(e);process.exitCode=1;});

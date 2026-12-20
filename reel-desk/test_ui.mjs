// A simulated DOM with actual HTTP requests, not a full browser rendering test.
import fs from 'node:fs';import vm from 'node:vm';import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';import os from 'node:os';import path from 'node:path';import {once} from 'node:events';import {File} from 'node:buffer';
const html=fs.readFileSync('web/index.html','utf8');
const sample=process.argv[2]||path.join(fs.mkdtempSync(path.join(os.tmpdir(),'reeldesk-ui-')),'sample.mp4');
if(!process.argv[2])execFileSync('python3',['make_sample.py',sample]);
class Element {
 constructor(tag){this.tag=tag;this.children=[];this.files=[];this.classList={toggle(){}}}
 append(...nodes){this.children.push(...nodes)} prepend(...nodes){this.children.unshift(...nodes)}
 replaceChildren(){this.children=[]} querySelectorAll(){return this.children.flatMap(n=>[n,...n.querySelectorAll()]).filter(n=>n.tag==='input'||n.tag==='button')}
 load(){} removeAttribute(k){delete this[k]} remove(){} click(){ if(this.onclick)return this.onclick(); this.clicked=true }
}
const nodes=new Map([...html.matchAll(/id="([^"]+)"/g)].map(m=>[m[1],new Element(m[1])]));
const document={getElementById:id=>nodes.get(id),createElement:t=>new Element(t),body:new Element('body')};
const proc=spawn('python3',['app.py','--no-browser']);const [chunk]=await once(proc.stdout,'data');const base=chunk.toString().match(/http:\/\/\S+/)[0];const get=id=>nodes.get(id);
try{
 let report;
 vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1],{document,fetch:(path,...args)=>fetch(new URL(path,base),...args), Blob,URL:{createObjectURL:b=>{report=b;return 'blob:test'},revokeObjectURL(){}},setTimeout:()=>{}});
 assert(get('render').disabled);
 get('source').files=[new File([fs.readFileSync(sample)],'Wide résumé.mp4',{type:'video/mp4'})]; await get('source').onchange();
 assert.match(get('status').textContent,/Source ready/);
 get('target').valueAsNumber=1;get('count').valueAsNumber=2;await get('suggest').onclick();
 assert.equal(get('clips').children.length,2);
 get('manual').onclick();assert.equal(get('clips').children.length,3);
 get('fit').value='crop';get('preset').value='clean';get('title').value='Local demo';
 await get('batch').onclick();assert.match(get('status').textContent,/3 of 3/);
 assert.equal(get('results').children.length,3);
 for(const block of get('results').children){
  const download=block.children.find(n=>n.tag==='a');
  assert(download.download.endsWith('.mp4'));
  const result=await fetch(new URL(download.href,base));assert(result.ok);assert((await result.arrayBuffer()).byteLength>1000);
 }
 get('report').onclick();assert.equal(JSON.parse(await report.text()).exports.length,3);
 assert(document.body.children[0].clicked);console.log('PASS: UI event handlers and real API: import, suggest, manual range, batch, MP4 links and report.');
}finally{proc.kill()}

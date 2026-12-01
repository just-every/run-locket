// Companion to word-template-open.mjs: open actual review outputs through
// LibreOffice, including pending revisions and threaded Word comments.
import assert from 'node:assert/strict'
import { mkdtemp,writeFile,readFile,rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync,spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { DOMParser } from '@xmldom/xmldom'
import { extractText } from 'unpdf'
import { installation } from '../api/harness.mjs'
import { structuralWordReviewFixture,uploadedWordReview } from '../api/word-review-fixture.mjs'
const h=await installation(),root=await mkdtemp(join(tmpdir(),'locket-review-open-'))
function openWithWriter(path,format){
 const result=spawnSync('soffice',[`-env:UserInstallation=file://${join(root,'profile')}`,'--headless','--convert-to',format,'--outdir',root,path],{timeout:90000,encoding:'utf8'})
 if(result.error)throw result.error
 const log=result.stdout+result.stderr
 assert.equal(result.status,0,log)
 assert.doesNotMatch(log,/repair|corrupt|error/i)
}
try{
 const x=await uploadedWordReview(h),state=await h.owner.state(),comment=state.comments.find(c=>c.version_id===x.uploaded.versionId&&c.body===x.commentBodies[0])
 await h.owner.command('comment.add',{agreementId:x.a.id,versionId:x.uploaded.versionId,parentId:comment.id,body:'Our reply: the payment period is agreed.'})
 const reviewed=await h.owner.command('word.review',{agreementId:x.a.id,version:x.a.version,versionId:x.uploaded.versionId,decisions:x.decisions})
 let a=(await h.owner.state()).agreements.find(a=>a.id===x.a.id)
 const edited=await h.owner.command('word.review',{agreementId:a.id,version:a.version,versionId:reviewed.versionId,edit:{start:0,end:1,replacement:'One'}})
 a=(await h.owner.state()).agreements.find(row=>row.id===x.a.id)
 for(const kind of ['redline','clean']){
  const output=await h.owner.command('word.output',{agreementId:x.a.id,version:a.version,versionId:edited.versionId,kind,confirmCleanup:true}),bytes=Buffer.from(await(await h.owner.request('/api/locket/files/'+output.artifactId)).arrayBuffer()),path=join(root,kind+'.docx')
  await writeFile(path,bytes);execFileSync('unzip',['-t',path],{stdio:'pipe'})
  openWithWriter(path,'pdf')
  const rendered=await readFile(join(root,kind+'.pdf')),content=(await extractText(new Uint8Array(rendered),{mergePages:true})).text
  for(const phrase of ['Payment','30 days','$2,000,000','Maintain insurance.','Firm legal department','Confidential template','600.00'])assert.ok(content.includes(phrase),phrase+' '+content)
  console.log(`PASS ${kind}: LibreOffice opened and rendered format-preserving Word without repair.`)
 }
 const structural=await uploadedWordReview(h,structuralWordReviewFixture()),before=await h.owner.state()
 const source=before.artifacts.find(row=>row.version_id===structural.uploaded.versionId&&row.role==='original')
 const thread=before.comments.find(row=>row.version_id===structural.uploaded.versionId&&row.body===structural.commentBodies[1])
 const reply='Our reply: priority support confirmed.'
 await h.owner.command('comment.add',{agreementId:structural.a.id,versionId:structural.uploaded.versionId,parentId:thread.id,body:reply})
 const saved=await h.owner.command('word.review',{agreementId:structural.a.id,version:structural.a.version,versionId:structural.uploaded.versionId,decisions:structural.decisions})
 const artifact=(await h.owner.state()).artifacts.find(row=>row.version_id===saved.versionId&&row.role==='original')
 const download=await h.owner.request('/api/locket/files/'+artifact.id),path=join(root,'structural.docx')
 assert.equal(download.status,200)
 await writeFile(path,Buffer.from(await download.arrayBuffer()))
 execFileSync('unzip',['-t',path],{stdio:'pipe'})
 openWithWriter(path,'fodt')
 const writer=new DOMParser().parseFromString(await readFile(join(root,'structural.fodt'),'utf8'),'application/xml')
 const nodes=(parent,tag)=>Array.from(parent.getElementsByTagName(tag))
 const body=nodes(writer,'office:text')[0]
 const paragraphs=Array.from(body.childNodes).filter(node=>node.nodeName==='text:p')
 const annotations=nodes(body,'office:annotation')
 assert.equal(annotations.length,structural.commentBodies.length+1)
 for(const comment of [...structural.commentBodies,reply])assert.ok(annotations.some(node=>node.textContent.includes(comment)),comment)
 for(const node of annotations)node.parentNode.removeChild(node)
 assert.deepEqual(paragraphs.map(node=>node.textContent),[
  'Accepted deletion joins this sentence.','Rejected insertion joins this sentence too.',
  'Accepted insertion keeps a break.','First separate paragraph.',
  'Rejected deletion keeps a break.','Second separate paragraph.','End of pricing.',
 ])
 assert.equal(nodes(body,'table:table').length,1)
 assert.deepEqual(nodes(body,'table:table-row').map(row=>nodes(row,'table:table-cell').map(cell=>nodes(cell,'text:p').map(p=>p.textContent).join('\n'))),[
  ['Service','Price USD'],['Priority support','150.00'],['Standard support','75.00'],
 ])
 openWithWriter(path,'pdf')
 const structuralPdf=await readFile(join(root,'structural.pdf')),rendered=(await extractText(new Uint8Array(structuralPdf),{mergePages:true})).text
 for(const phrase of ['Accepted deletion joins this sentence.','Priority support','Standard support','Firm legal department','Confidential template'])assert.ok(rendered.includes(phrase),phrase)
 const original=await h.owner.request('/api/locket/files/'+source.id)
 assert.equal(original.headers.get('x-locket-sha256'),createHash('sha256').update(structural.bytes).digest('hex'))
 assert.deepEqual(Buffer.from(await original.arrayBuffer()),structural.bytes)
 console.log('PASS structural review: LibreOffice opened the new version with the expected paragraphs, table rows and comments. The uploaded original kept its digest and bytes.')
 console.log('PASS Word review opening at '+execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim())
}finally{await h.close();await rm(root,{recursive:true,force:true})}

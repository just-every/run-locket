import { test,expect,type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { productPage } from './product-harness.mjs'
import { file,pdf } from '../api/files.mjs'
import { agreement,approvePacket,configureConnection,digest,manualPacket,preparePacket,pricedOrderForm,recipient,signatureEdge,signerRules,signingTemplate,templatePacket } from '../api/signature-packet-fixture.mjs'
test.use({ignoreHTTPSErrors:true,locale:'en-US',timezoneId:'America/New_York'})

test('SIGN-002 records the provider signer change and prefills the replacement for execution', async ({ page }) => {
  const { owner, origin, close } = await productPage(page, { width: 390 })
  try {
    const { id } = await manualPacket(owner)
    const { packageId } = await preparePacket(owner, id)
    const current = await agreement(owner, id)
    await owner.command('package.sent', { agreementId: id, version: current.version, packageId, envelopeId: 'SYNTHETIC-SAME-ENVELOPE' })
    await page.goto(origin + `/app#agreement/${id}/signature`)
    const packages = page.getByRole('heading', { name: 'Signature packages', exact: true }).locator('..')
    await packages.getByText('Record signer correction or reassignment', { exact: true }).click()
    await expect(packages.getByLabel('Signer to change').locator('option')).toHaveCount(1)
    await packages.getByLabel('Corrected or replacement name').fill('Robin Delegate')
    await packages.getByLabel('Corrected or replacement email').fill('robin@example.test')
    await packages.getByLabel('Reason for signer change').fill('The original signer delegated in the signing service.')
    await packages.getByLabel('Signer change evidence (PDF)').setInputFiles({
      name: 'provider-change.pdf', mimeType: 'application/pdf', buffer: pdf('Synthetic signer delegation confirmation'),
    })
    await packages.getByRole('checkbox', { name: /I confirmed the signing service/ }).check()
    await packages.getByRole('button', { name: 'Record signer change', exact: true }).click()
    await expect(packages.getByRole('heading', { name: 'Signer change history' })).toBeVisible()
    await expect(packages.getByText('Robin Delegate <robin@example.test> · signer', { exact: true })).toBeVisible()
    await expect(packages.getByTitle('SYNTHETIC-SAME-ENVELOPE', { exact: true })).toBeVisible()
    await expect(packages.getByRole('link', { name: 'Signer change evidence' })).toBeVisible()
    await page.goto(origin + `/app#agreement/${id}/execution`)
    await expect(page.getByLabel('Signed by (Name <email>, one per line)')).toHaveValue('Robin Delegate <robin@example.test>')
    await expect(page.getByLabel('Envelope ID')).toHaveValue('SYNTHETIC-SAME-ENVELOPE')
  } finally {
    await close()
  }
})

async function generatePricedOrderForm(page: Page) {
 for(const width of [1440,390]){
  const product=await productPage(page,{width}),{h,origin}=product
  try{
   const {template,lineItems,reviewedPdf}=await pricedOrderForm(h)
   const request=await h.owner.command('request.create',{
    title:'Synthetic MSA with order form',type:'nda',party:{name:'Ridgeway Services',kind:'customer'},
    file:file('msa.pdf',pdf('Synthetic MSA')),text:'Synthetic MSA',
   })
   await page.goto(origin+`/app#agreement/${request.id}/signature`)
   await page.getByText('Generate a priced order form',{exact:true}).click()
   await page.getByLabel('Approved Word order-form template').selectOption(template.versionId)
   for(const mark of template.marks.filter(m=>m.kind==='field')){
    await page.getByLabel(mark.label,{exact:false}).fill(template.fields[mark.name as keyof typeof template.fields])
   }
   await page.getByRole('button',{name:'Add line item',exact:true}).click()
   for(const [index,item] of lineItems.entries()){
    await page.getByLabel(`Item ${index+1} description`).fill(item.description)
    await page.getByLabel(`Item ${index+1} quantity`).fill(item.quantity)
    await page.getByLabel(`Item ${index+1} unit price (USD)`).fill(item.unitPrice)
   }
   await expect(page.getByText('Calculated USD total: $526.00',{exact:true})).toBeVisible()
   await page.getByRole('button',{name:'Generate order form DOCX',exact:true}).click()
   const docx=page.getByRole('link',{name:'Download generated order form DOCX',exact:true})
   await expect(docx).toBeVisible()
   const sourceId=(await docx.getAttribute('href'))!.split('/').at(-1)!
   await h.owner.command('package.document.generate',{
    agreementId:request.id,version:(await agreement(h.owner,request.id)).version,
    templateVersionId:template.versionId,fields:template.fields,lineItems:[{...lineItems[0],quantity:'2'}],
   })
   await page.reload()
   await page.getByText('Generate a priced order form',{exact:true}).click()
   await expect(docx).toHaveCount(0)
   await expect(page.getByLabel('Reviewed order form PDF',{exact:true})).toHaveCount(0)
   await page.getByLabel('Generated order form',{exact:true}).selectOption(sourceId)
   await expect(docx).toBeVisible()
   const [download]=await Promise.all([page.waitForEvent('download'),docx.click()])
   expect(download.suggestedFilename()).toBe('order-form-v1.docx')
   expect(await download.failure()).toBeNull()

   await page.getByLabel('Reviewed order form PDF',{exact:true}).setInputFiles({name:'reviewed-order-form.pdf',mimeType:'application/pdf',buffer:reviewedPdf})
   await page.getByRole('button',{name:'Attach reviewed order form PDF',exact:true}).click()
   await expect(page.getByRole('checkbox',{name:'reviewed-order-form.pdf',exact:true})).toBeChecked()
   const attachment=(await h.owner.state()).artifacts.find(f=>f.agreement_id===request.id&&f.filename==='reviewed-order-form.pdf')
   expect(JSON.parse(attachment.provenance).generatedDocumentId).toBe(sourceId)
   await page.getByLabel('Packet recipient 1 name').fill(recipient.name)
   await page.getByLabel('Packet recipient 1 email').fill(recipient.email)
   await page.getByLabel('Reason for packet changes').fill('Reviewed the PDF exported from the priced order form.')
   const saved=page.waitForResponse(r=>r.url()===origin+'/api/locket/commands'&&r.request().method()==='POST')
   await page.getByRole('button',{name:'Save signing packet',exact:true}).click()
   const receipt=await (await saved).json()
   expect(receipt.ok,JSON.stringify(receipt.error)).toBe(true)
   await expect(page.locator('main')).toHaveAttribute('aria-busy','false')
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true)

   await approvePacket(h.owner,request.id)
   await page.goto(origin+`/app#agreement/${request.id}/approvals`)
   await page.reload()
   const covered=page.getByRole('region',{name:'Signing packet covered by approval',exact:true}).first()
   await expect(covered.getByRole('link',{name:'reviewed-order-form.pdf',exact:true})).toBeVisible()
   await expect(covered).toContainText(digest(reviewedPdf))
   await covered.getByText('Review signature fields and template blocks',{exact:true}).click()
   await expect(covered).toContainText('signature · counterparty · reviewed-order-form.pdf anchor /order_signature/')
   await expect(covered).toContainText('date · counterparty · reviewed-order-form.pdf anchor /order_date/')
  }finally{await product.close()}
 }
}

test(`Signature coordinator reviews template packet, previews signer rules and places page seven fields with CC at 1440px/390px`,async({page})=>{
 test.setTimeout(360_000)
 await test.step('Generate and review a priced order form at both widths', () => generatePricedOrderForm(page))
 for(const width of [1440,390]){
 const edge=signatureEdge(),product=await productPage(page,{width,...edge}),{h,origin}=product
 const click=async(label:string)=>{const response=page.waitForResponse(r=>r.url()===origin+'/api/locket/commands'&&r.request().method()==='POST');await page.getByRole('button',{name:label,exact:true}).click();const body=await (await response).json();expect(body.ok,JSON.stringify(body.error)).toBe(true);await expect(page.locator('main')).toHaveAttribute('aria-busy','false');return body.result}
 const shot=async(name:string)=>{expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);if(process.env.LOCKET_SCREENSHOTS){await mkdir(process.env.LOCKET_SCREENSHOTS,{recursive:true});await page.screenshot({path:join(process.env.LOCKET_SCREENSHOTS,`${width}-signature-${name}.png`),fullPage:true})}}
 try{
  const people=await signerRules(h),main=await signingTemplate(h.owner,'MSA'),dpa=await signingTemplate(h.owner,'DPA')
  const id=await templatePacket(h.owner,{main,dpa}),prepared=await preparePacket(h.owner,id)
  await page.goto(origin+`/app#agreement/${id}/signature`)
  await expect(page.getByRole('heading',{name:'Signature packages',exact:true})).toBeVisible()
  await expect(page.getByText('Internal signer selected by published rule.')).toBeVisible()
  await expect(page.getByText(/signature · internal · page 1 · template anchor/).first()).toBeVisible()
  await expect(page.getByText('DPA.pdf',{exact:false}).first()).toBeVisible()
  await shot('template-packet')
  await page.goto(origin+`/app#agreement/${id}/approvals`)
  const covered=page.getByRole('region',{name:'Signing packet covered by approval',exact:true})
  await expect(covered).toContainText('cfo@example.test');await expect(covered.getByRole('link',{name:'DPA.pdf',exact:true})).toBeVisible();await shot('approval-packet')
  await page.goto(origin+`/app#agreement/${id}/signature`)
  await page.getByText('Review provider-tagged PDFs before approval',{exact:true}).click()
  await click('Prepare Acrobat Sign review PDFs')
  await expect(page.getByRole('link',{name:'Review adobe-acrobat-sign-DPA.pdf',exact:true})).toBeVisible()
  await click('Prepare Dropbox Sign review PDFs')
  await expect(page.getByRole('link',{name:'Review dropbox-sign-DPA.pdf',exact:true})).toBeVisible()
  await shot('native-tag-review')
  await approvePacket(h.owner,id)
  await page.goto(origin+`/app#agreement/${id}/approvals`);await page.reload()
  await page.getByText('Review adobe-acrobat-sign exact tagged PDFs',{exact:true}).click()
  await page.getByText('Review dropbox-sign exact tagged PDFs',{exact:true}).click()
  await expect(page.getByRole('link',{name:'adobe-acrobat-sign-DPA.pdf',exact:true})).toBeVisible()
  await expect(page.getByRole('link',{name:'dropbox-sign-DPA.pdf',exact:true})).toBeVisible()
  await shot('tagged-approval-packet')
  await page.goto(origin+`/app#agreement/${id}/signature`)
  await page.getByText('Owner signing settings',{exact:true}).click()
  await page.getByLabel('Preview USD value',{exact:true}).fill('50000')
  await click('Preview signer route')
  await expect(page.getByRole('status').filter({hasText:'Selected signer:'})).toContainText('vp-sales@example.test')
  await h.owner.command('signature.availability',{operatorId:people.cfo.id,version:0,away:true})
  await page.getByLabel('Preview USD value',{exact:true}).fill('250000')
  await click('Preview signer route')
  await expect(page.getByRole('status').filter({hasText:'Selected signer:'})).toContainText('fallback@example.test')
  await shot('fallback-preview')
  const source=pdf('Synthetic counterparty agreement for page seven',7),request=await h.owner.command('request.create',{title:'Synthetic manual signing',type:'nda',party:{name:'Synthetic paper counterparty',kind:'customer'},file:file('counterparty.pdf',source),text:'Synthetic counterparty agreement for page seven'})
  await configureConnection(h.owner,'docusign')
  await page.goto(origin+`/app#agreement/${request.id}/signature`);await page.reload()
  await page.getByLabel('Packet recipient 1 name').fill('Synthetic counterparty')
  await page.getByLabel('Packet recipient 1 email').fill('signer@example.test')
  await page.getByRole('button',{name:'Add packet recipient',exact:true}).click()
  await page.getByLabel('Packet recipient 2 name').fill('Synthetic copy recipient')
  await page.getByLabel('Packet recipient 2 email').fill('cc@example.test')
  await page.getByLabel('Packet recipient 2 action').selectOption('copy')
  await page.getByLabel('Packet recipient 2 party role').fill('copy')
  await click('Load PDF page dimensions')
  await page.getByLabel('Field page',{exact:true}).fill('7')
  const pdfPage=page.getByRole('img',{name:'Signing PDF page 7',exact:true})
  await expect(pdfPage).toHaveAttribute('data-rendered','true')
  expect(await pdfPage.evaluate((canvas:HTMLCanvasElement)=>{const pixels=canvas.getContext('2d')!.getImageData(0,0,canvas.width,canvas.height).data;for(let i=0;i<pixels.length;i+=4)if(pixels[i+3]>0&&pixels[i]<100&&pixels[i+1]<100&&pixels[i+2]<100)return true;return false})).toBe(true)
  await page.getByRole('button',{name:'Place signature on page 7',exact:true}).click({position:{x:80,y:250}})
  await page.getByLabel('Field kind',{exact:true}).selectOption('date')
  await page.getByRole('button',{name:'Add field at coordinates',exact:true}).click()
  await page.getByLabel('Field 2 y',{exact:true}).fill('600')
  // Our rule-selected fallback also signs this packet; place its own block explicitly.
  await page.getByLabel('Field party role',{exact:true}).fill('internal')
  await page.getByLabel('Field kind',{exact:true}).selectOption('signature')
  await page.getByRole('button',{name:'Add field at coordinates',exact:true}).click()
  await page.getByLabel('Field 3 y',{exact:true}).fill('650')
  await page.getByLabel('Reason for packet changes',{exact:true}).fill('Coordinator placed signature and date on page seven and added a CC.')
  await click('Save signing packet')
  const placement=page.getByRole('button',{name:'Place signature on page 7',exact:true})
  await placement.focus();await expect(page.getByRole('tooltip',{name:'Place field',exact:true})).toBeVisible();await shot('field-tooltip');await placement.blur();await page.mouse.move(0,0);await placement.hover();await expect(page.getByRole('tooltip',{name:'Place field',exact:true})).toBeVisible({timeout:1000});await shot('field-tooltip-hover');await page.mouse.move(0,0)
  await shot('page-seven-fields')
  await approvePacket(h.owner,request.id)
  await page.reload()
  const pkg=await click('Prepare signature package')
  await page.getByRole('checkbox',{name:'I authorize this exact packet, recipients, fields and connection for this provider operation.'}).check()
  await click('Send approved packet')
  await expect(page.getByRole('status').filter({hasText:'Provider operation:'})).toContainText('Provider operation: sent')
  const sent=edge.requests.at(-1)
  expect(sent.documents[0].bytes).toEqual(source)
  expect(sent.body.recipients.carbonCopies[0].email).toBe('cc@example.test')
  const manifest=JSON.parse((await h.owner.state()).packages.find((p:any)=>p.id===pkg.packageId).manifest)
  expect(manifest.fields.every((f:any)=>f.page===7)).toBe(true)
  expect(manifest.fields.some((f:any)=>f.kind==='date')).toBe(true)
  expect((await agreement(h.owner,request.id)).status).toBe('out_for_signature')
  await shot('packet-provider-receipt')
 }finally{await product.close()}
 }
})

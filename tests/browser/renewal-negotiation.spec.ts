import { test, expect } from '@playwright/test'
import { productPage } from './product-harness.mjs'
import { accountingBindings, accountingFake, renewalBriefFixture } from '../api/renewal-brief-fixture.mjs'

test.use({ ignoreHTTPSErrors:true, locale:'en-US', timezoneId:'America/New_York' })

for(const width of [1440,390]) test(`AGENT-004 reviews the opening offer and counter, records manual sending and opens the amendment at ${width}px`,async({page})=>{
 const product=await productPage(page,{width,bindings:{...accountingBindings,TEST_NOW:String(Date.parse('2026-10-17T14:00:00Z'))},outboundResponse:accountingFake([])})
 const {h,origin,command}=product
 const section=page.getByRole('region',{name:'Renewal negotiation',exact:true})
 const submit=async(label:string)=>{
  const pending=page.waitForResponse(r=>r.url()===origin+'/api/locket/commands'&&r.request().method()==='POST')
  await section.getByRole('button',{name:label,exact:true}).click()
  const body=await (await pending).json()
  expect(body.ok,JSON.stringify(body.error)).toBe(true)
  await expect(page.locator('main')).toHaveAttribute('aria-busy','false')
 }
 try{
  const {source,due}=await renewalBriefFixture(h)
  const template=await command('template.create',{
   type:'amendment',name:'Renewal amendment',
   body:'Annual price USD {{annual_price}} for {{term_months}} months. [[clause:sla]]',
   fields:[{name:'annual_price',label:'Annual price'},{name:'term_months',label:'Term in months'}],
   clauses:[{key:'sla',title:'Availability',variants:[{id:'retain',label:'Keep SLA',text:'Availability remains at 99.9%.'}]}],
  })
  await command('template.decide',{versionId:template.versionId,decision:'approve'})
  await h.setTime(due)
  await command('renewal.brief.prepare',{agreementId:source.id})
  await page.goto(origin+'/app#renewals')
  await section.getByText('Set negotiation mandate',{exact:true}).click()
  await section.getByLabel('Target annual price (USD)').fill('95000')
  await section.getByLabel('Walk-away annual price (USD)').fill('98000')
  await section.getByLabel('Minimum term (months)').fill('24')
  await section.getByLabel('Maximum term (months)').fill('24')
  await section.getByRole('checkbox',{name:/Keep SLA/}).check()
  await submit('Save negotiation mandate')

  await section.getByText('Prepare an opening offer',{exact:true}).click()
  await expect(section.getByLabel('Opening term (months)')).toHaveValue('24')
  await submit('Draft opening offer')
  let round=section.getByRole('article',{name:'Negotiation round 1'})
  await expect(round).toContainText('USD 95000.00 per year for 24 months')
  await round.getByLabel('Response decision').selectOption('approve')
  await submit('Record response decision')
  await round.getByLabel('Sending excerpt or reference').fill('Sent the approved opening offer by email.')
  await submit('Record manual sending')

  await section.getByText('Record a counteroffer',{exact:true}).click()
  await section.getByLabel('Counteroffer annual price (USD)').fill('97000')
  await section.getByLabel('Counteroffer term (months)').fill('24')
  await section.getByLabel('Availability',{exact:true}).selectOption({label:'Keep SLA'})
  await section.getByLabel('Counteroffer excerpt or reference').fill('Supplier email offers $97,000 for 24 months at the existing SLA.')
  await submit('Assess counteroffer')
  await expect(section).toContainText('Response needs approval')
  await expect(section).toContainText('$96,000 USD per year for 24 months')
  round=section.getByRole('article',{name:'Negotiation round 2'})
  await round.getByLabel('Response decision').selectOption('approve')
  await submit('Record response decision')
  await round.getByLabel('Sending excerpt or reference').fill('Sent the approved response by email.')
  await submit('Record manual sending')
  await round.getByLabel('Acceptance excerpt or reference').fill('Supplier confirms the approved response by email.')
  await submit('Record accepted offer and draft amendment')
  await expect(section).toContainText('Accepted approved response')
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true)
  await section.getByRole('link',{name:/Open linked amendment/}).click()
  await expect(page.getByRole('heading',{name:'Renewal amendment: synthetic-locket supplier',exact:true})).toBeVisible()
 }finally{await product.close()}
})

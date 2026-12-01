import { readFile } from 'node:fs/promises'
import { PDFDocument, StandardFonts, PDFOperator, beginText, endText, setFontAndSize, moveText } from 'pdf-lib'
export const pdfClause='Aurora escrow ends on 2028-12-31 with 45 days notice.'
export async function embeddedPdf(label='synthetic-locket-1',{blankPage=false,pageCount=20}={}){
 const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica)
 const image=blankPage?await pdf.embedPng(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6XR8AAAAASUVORK5CYII=','base64')):null
 for(let n=1;n<=pageCount;n++){
  const page=pdf.addPage([612,792])
  if(image&&n===20){page.drawImage(image,{x:50,y:50,width:500,height:680});continue}
  page.drawText(`${label} page ${n}`,{x:50,y:740,size:12,font})
  if(n===14){
   // Ordinary PDF word spacing uses a TJ displacement instead of a space glyph;
   // smaller adjustments within a word are kerning, not word boundaries.
   page.pushOperators(beginText(),setFontAndSize(page.node.newFontDictionary(font.name,font.ref),12),moveText(50,700),PDFOperator.of('TJ',[
    pdf.context.obj([font.encodeText('Au'),-25,font.encodeText('rora'),-278,font.encodeText('escrow ends on 2028-12-31 with 45 days notice.')]),
   ]),endText())
  }else page.drawText(`Ordinary provision ${n} keeps its original wording.`,{x:50,y:700,size:12,font})
 }
 return Buffer.from(await pdf.save({useObjectStreams:true}))
}
export const nativePdfImport=(bytes,label='synthetic-locket-1')=>({title:label,type:'other',party:{name:label,kind:'supplier'},sourceSystem:'synthetic-locket',sourceId:label,signed:true,file:{filename:label+'.pdf',base64:bytes.toString('base64')}})


// The scan images contain pixels only. Reuse one ordinary image across pages to
// keep the fixture small, with the term on its own image on page 14.
export async function scannedPdf({ mixed = false } = {}) {
 const pdf = await PDFDocument.create()
 const [ordinary, special] = await Promise.all(['ordinary', 'page-14'].map(async name =>
  pdf.embedPng(await readFile(new URL(`../fixtures/pdf-ocr/${name}.png`, import.meta.url)))))
 const font = mixed ? await pdf.embedFont(StandardFonts.Helvetica) : null
 for (let number = 1; number <= 20; number++) {
  const page = pdf.addPage([612, 792])
  if (number === 14 || number === 15 || !font) page.drawImage(number === 14 ? special : ordinary, { x: 42, y: 600, width: 528, height: 141 })
  else page.drawText(`Ordinary embedded provision ${number}.`, { x: 50, y: 720, size: 14, font })
 }
 return Buffer.from(await pdf.save({ useObjectStreams: true }))
}

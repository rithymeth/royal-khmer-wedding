'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
const root=path.join(__dirname,'..'),reference=Buffer.from('0000000000000000000000000000000000000000000000000000000000000000000000000000000201000b0701120b030d08010301000000000000000000000000000301001811053c2e1a4e3d273e311c1811060302000000000000000000000e080241301c7461478b79626f5e473d2f1e0e090300000000000001000019110657442f907d66c6bab088776351412f161006010000000000000000130e044538226b5d4a9582736b5c4a3f3320100c040000000000000000000705012e2315776356745c4c695b4f1e180a050400000000000000000000010000180f0770645b7f706422211c0605010000000000000000000000000000000303014d43383e3a33060705000000000000000000000000000000000000181a19939e9a757f7c0202020000000000000000000000000000000102003a413e939f9d7b8682020301000000000000000000080901131302282a097a868397a3a5747c740d0c020c0c020e0e0306070220200736370d5d66508b989a929ea1747a6e1a1a0b232408222408202308555e59798587879496859498798789737f802c322c21200a21240a1b1d091418072127141721141c2315171e0e0e13041919060a0c031213050b0e04','hex');
const css="\n#thankYouFooter.footer-portrait{\n position:relative;isolation:isolate;display:flex;flex-direction:column;align-items:center;\n min-height:clamp(640px,155vw,880px);margin:24px auto 0;padding:32px 16px 28px;\n border-radius:20px;border:1px solid #caa36066;overflow:hidden;\n background-color:#32101c;background-image:linear-gradient(180deg,#240913e8 0%,#290e1bbd 22%,#18091029 42%,#19091200 62%,#260b17b3 78%,#350e20f2 100%),var(--footer-portrait-url);\n background-position:center,center 55%;background-repeat:no-repeat;background-size:cover;\n box-shadow:0 12px 36px #17040d70;text-shadow:0 2px 6px #16070c,0 0 14px #140910;\n}\n#thankYouFooter.footer-portrait>h2,#thankYouFooter.footer-portrait>.names,#thankYouFooter.footer-portrait>p{max-width:100%;color:#fff7e6}\n#thankYouFooter.footer-portrait>.names{font-size:clamp(21px,5vw,29px);line-height:1.85;margin:8px 0 18px}\n#thankYouFooter.footer-portrait #share{margin-top:auto;min-height:48px;background:#3a1425d9;border-color:#ecd39c!important;box-shadow:0 3px 16px #10070c80}\n#thankYouFooter.footer-portrait #replayIntro{min-height:44px;background:#2d0d1bc9}\n#thankYouFooter.footer-portrait .share-link:not(.hidden){background:#fffdf8;color:#481729;max-width:100%}\n#thankYouFooter.footer-portrait .heading-flourish{color:#edcd83}\n@media(max-width:370px){#thankYouFooter.footer-portrait{padding:24px 10px;min-height:630px}#thankYouFooter.footer-portrait>.names{font-size:21px}}\n";
async function main(){
 const sharp=require('sharp');
 const files=(await fs.readdir(path.join(root,'photos'))).filter(f=>/^[a-z0-9-]+\.webp$/.test(f));
 const ranked=[];
 for(const file of files){
  const src=path.join(root,'photos',file),metadata=await sharp(src).metadata();
  if(Math.abs(metadata.width/metadata.height-853/1280)>.035)continue;
  const data=await sharp(src).rotate().resize(10,15,{fit:'fill'}).toColourspace('srgb').removeAlpha().raw().toBuffer();
  if(data.length!==reference.length)continue;
  const error=data.reduce((sum,v,i)=>sum+Math.abs(v-reference[i]),0)/reference.length;
  ranked.push({file,error});
 }
 ranked.sort((a,b)=>a.error-b.error);
 const first=ranked[0],second=ranked[1];
 console.log('Footer photo match candidates:',JSON.stringify(ranked.slice(0,5)));
 if(!first||first.error>6||(second&&second.error-first.error<3)){
  await fs.writeFile(path.join(root,'footer-photo.css'),'/* No verified match; original thank-you design. */\n');
  console.warn('FOOTER PHOTO NOT VERIFIED: uploaded photo must be added separately.');
  return;
 }
 await fs.writeFile(path.join(root,'footer-photo.css'),'#thankYouFooter.footer-portrait{--footer-portrait-url:url("photos/'+first.file+'");}\n'+css);
 console.log('FOOTER PHOTO VERIFIED: photos/'+first.file+'; mean RGB error '+first.error.toFixed(2));
}
main().catch(async e=>{console.warn('Footer photo resolution failed:',e.message);await fs.writeFile(path.join(root,'footer-photo.css'),'/* Original thank-you design fallback. */\n')});

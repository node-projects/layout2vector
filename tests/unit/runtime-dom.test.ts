import { test, expect } from '@playwright/test';
import { setupPage } from '../helpers.js';

test('clipped pre-wrap captions retain browser lines and rotated geometry', async ({page}) => {
  await setupPage(page, `<div id="caption" style="width:180px;height:160px;overflow:hidden;white-space:pre-wrap;font:16px Arial;transform:rotate(12deg);transform-origin:0 0">A long paragraph with enough words to wrap across several browser lines.\nAnother line with more wrapping words.</div>`);
  const result = await page.evaluate(async () => {
    const root = document.querySelector('#caption')!;
    const ir = await (window as any).__HC.extractIR(root,{includeText:true});
    const texts = ir.filter((node:any)=>node.type==='text');
    return { count:texts.length, text:texts.map((node:any)=>node.text).join(' '), rotated:texts.some((node:any)=>Math.abs(node.quad[1].y-node.quad[0].y)>1) };
  });
  expect(result.count).toBeGreaterThan(3);
  expect(result.text).toContain('paragraph');
  expect(result.text).toContain('wrapping words.');
  expect(result.rotated).toBe(true);
});

test('iframe native controls export displayed values and portable bars',async({page})=>{
 await setupPage(page,'<iframe></iframe>');
 const result=await page.evaluate(async()=>{
   const frame=document.querySelector('iframe')!;const doc=frame.contentDocument!;
   doc.body.innerHTML='<input value="Displayed value"><meter value="0.6" style="width:120px;height:20px"></meter><progress value="0.4" style="width:120px;height:20px"></progress>';
   const hc=(window as any).__HC;
   const summaries=[];
   for(const control of doc.body.children) {
     const ir=await hc.extractIR(control,{includeText:true,convertFormControls:true});
     summaries.push({text:ir.filter((n:any)=>n.type==='text').map((n:any)=>n.text).join(''),polygons:ir.filter((n:any)=>n.type==='polygon').length});
   }
   return summaries;
 });
 expect(result[0].text).toContain('Displayed value');
 expect(result[1].polygons).toBeGreaterThanOrEqual(2);
 expect(result[2].polygons).toBeGreaterThanOrEqual(2);
});

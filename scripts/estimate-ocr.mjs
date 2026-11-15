// Planning calculator only. This script never calls an API or reads credentials.
const price={inputPerMillion:0.10,outputPerMillion:0.50};
const yenPerDollar=150;
const outputTokens=400;
const inputs=[1000,3000,6000];
const quantities=[100,1000,3000];
const rows=inputs.flatMap(inputTokens=>quantities.map(cards=>{
 const usd=(inputTokens*price.inputPerMillion+outputTokens*price.outputPerMillion)/1e6*cards;
 return {inputTokens,outputTokens,cards,usd:Number(usd.toFixed(6)),yen:Number((usd*yenPerDollar).toFixed(2)),usdWith20PercentRetries:Number((usd*1.2).toFixed(6)),yenWith20PercentRetries:Number((usd*1.2*yenPerDollar).toFixed(2))};
}));
console.log(JSON.stringify({model:'gpt-6-luna',checkedOn:'2026-11-15',serviceTier:'standard',price,yenPerDollar,assumptions:'Input tokens include the image and instructions; estimates, not measured usage. Excludes taxes, exchange fees, storage and other applications.',rows},null,2));

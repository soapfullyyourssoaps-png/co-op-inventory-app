import { initialItems, initialTransactions, initialSettings } from './data.js';
const DB='coop-inventory-v17-github-inventory-fix'; // fresh v17 database to avoid stale hosted caches
let db;
let deferredInstall;
let selectedSalesMonth = new Date().toISOString().slice(0,7);
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const money=n=>(+n||0).toLocaleString(undefined,{style:'currency',currency:'USD'});
const today=()=>new Date().toISOString().slice(0,10);
function imageToDataUrl(file){return new Promise((res,rej)=>{if(!file) return res(''); const r=new FileReader(); r.onload=()=>res(r.result); r.onerror=()=>rej(r.error); r.readAsDataURL(file);});}
function monthEnd(month){const [y,m]=month.split('-').map(Number); return new Date(y,m,0).toISOString().slice(0,10);}
function currentMonth(){return today().slice(0,7);} function currentYear(){return today().slice(0,4);}
function openDb(){return new Promise((res,rej)=>{const r=indexedDB.open(DB,1);r.onupgradeneeded=e=>{const d=e.target.result; if(!d.objectStoreNames.contains('items')) d.createObjectStore('items',{keyPath:'sku'}); if(!d.objectStoreNames.contains('transactions')) d.createObjectStore('transactions',{keyPath:'id',autoIncrement:true}); if(!d.objectStoreNames.contains('settings')) d.createObjectStore('settings',{keyPath:'id'}); if(!d.objectStoreNames.contains('finance')) d.createObjectStore('finance',{keyPath:'id',autoIncrement:true}); if(!d.objectStoreNames.contains('audits')) d.createObjectStore('audits',{keyPath:'id',autoIncrement:true});};r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error);});}
function store(name,mode='readonly'){return db.transaction(name,mode).objectStore(name)}
function all(name){return new Promise((res,rej)=>{const r=store(name).getAll();r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error);});}
function put(name,obj){return new Promise((res,rej)=>{const r=store(name,'readwrite').put(obj);r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error);});}
function clear(name){return new Promise((res,rej)=>{const r=store(name,'readwrite').clear();r.onsuccess=()=>res();r.onerror=()=>rej(r.error);});}

async function repairInventoryFromSeed(){
  const items=await all('items');
  if(!items.length || typeof initialItems==='undefined') return;
  const seedBySku=Object.fromEntries(initialItems.map(i=>[i.sku,i]));
  let changed=false;
  for(const item of items){
    const seed=seedBySku[item.sku];
    if(!seed) continue;
    // GitHub/mobile cache issue repair: if an item exists but has no usable shelf quantity,
    // restore its seeded shelf count. Zero is a valid quantity and is not changed.
    if(item.quantity===undefined || item.quantity===null || item.quantity==='' || Number.isNaN(Number(item.quantity))){
      item.quantity=Number(seed.quantity)||0;
      changed=true;
      await put('items',item);
    }
  }
  if(changed){
    await put('transactions',{date:today(),type:'system_repair',sku:'',quantity:0,unitPrice:0,note:'System repaired missing inventory quantities from seed data.',createdAt:Date.now()});
  }
}
async function forceRestoreSeedQuantities(){
  const items=await all('items');
  const seedBySku=Object.fromEntries(initialItems.map(i=>[i.sku,i]));
  for(const item of items){
    const seed=seedBySku[item.sku];
    if(seed){ item.quantity=Number(seed.quantity)||0; await put('items',item); }
  }
  await put('transactions',{date:today(),type:'system_repair',sku:'',quantity:0,unitPrice:0,note:'User restored inventory quantities from spreadsheet seed data.',createdAt:Date.now()});
}

async function seed(force=false){if(!force && (await all('items')).length) return; await clear('items'); await clear('transactions'); await clear('settings'); await clear('finance'); await clear('audits'); for(const i of initialItems) await put('items',{previousPrice:null,leadDays:35,...i}); for(const t of initialTransactions) await put('transactions',{...t,date:normalizeMonthEndDate(t.date),createdAt:Date.now()}); await put('settings',{id:'main',themeColor:'teal',fontChoice:'system',...initialSettings,memberNumber:initialSettings.memberNumber||'348'});}
function normalizeMonthEndDate(date){if(!date) return today(); if(date.endsWith('-01')) return monthEnd(date.slice(0,7)); return date;}
async function getSettings(){return (await new Promise((res,rej)=>{const r=store('settings').get('main');r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)}))||{id:'main',...initialSettings,memberNumber:'348',themeColor:'teal',fontChoice:'system'};}
function normalizeItemNumber(v){return String(v||'').trim().replace(/^\d+[-–—]/,'').padStart(3,'0');}
function displaySku(sku,settings){const member=String(settings?.memberNumber||'348').trim()||'348'; return `${member}-${normalizeItemNumber(sku)}`;}
function nextSku(items){const max=items.reduce((m,i)=>Math.max(m,parseInt(normalizeItemNumber(i.sku),10)||0),0); return String(max+1).padStart(3,'0');}
function monthLabel(month){const [y,m]=month.split('-').map(Number); return new Date(y,m-1,1).toLocaleString(undefined,{month:'short',year:'numeric'});}
function periodStart(period){const d=new Date(); d.setHours(0,0,0,0); if(period==='monthly') d.setDate(1); if(period==='quarterly') d.setMonth(Math.floor(d.getMonth()/3)*3,1); if(period==='annual') d.setMonth(0,1); return d;}
function inPeriod(date,period){return new Date(date||today())>=periodStart(period);}

function monthLockStatus(month){
  // Sales month statuses:
  // current month = open; previous month = soft locked/review; older = hard locked/finalized.
  const now=new Date();
  const curIndex=now.getFullYear()*12+now.getMonth();
  const [y,m]=String(month||currentMonth()).split('-').map(Number);
  const idx=y*12+(m-1);
  if(idx>=curIndex) return 'open';
  if(idx===curIndex-1) return 'soft';
  return 'hard';
}
function monthlyNotes(txns,finance,month){
  const notes=[];
  txns.filter(t=>(t.date||'').slice(0,7)===month && (t.note||'').trim()).forEach(t=>{
    notes.push({at:t.createdAt||new Date(t.date||today()).getTime(), text:`${t.type||'entry'} ${t.sku?displaySku(t.sku,{memberNumber:'348'}):''}: ${t.note}`});
  });
  finance.filter(f=>(f.date||'').slice(0,7)===month && (f.description||'').trim()).forEach(f=>{
    notes.push({at:f.createdAt||new Date(f.date||today()).getTime(), text:`${f.type||'finance'}: ${f.description}`});
  });
  return notes.sort((a,b)=>(a.at||0)-(b.at||0));
}
function renderYearlySalesSheet(items,settings,txns,year=currentYear(),targetId='yearlySalesSheet'){
  const el=$('#'+targetId); if(!el) return;
  const months=Array.from({length:12},(_,i)=>`${year}-${String(i+1).padStart(2,'0')}`);
  el.innerHTML=`<table class="dataTable compactTable"><thead><tr><th>SKU</th><th>Item</th>${months.map(m=>`<th>${new Date(year,+m.slice(5)-1,1).toLocaleString(undefined,{month:'short'})}</th>`).join('')}<th>Year Total</th></tr></thead><tbody>${[...items].sort((a,b)=>a.sku.localeCompare(b.sku)).map(i=>{const vals=months.map(m=>monthlySoldTotal(txns,m,i.sku)); return `<tr><td><span class="pill">${displaySku(i.sku,settings)}</span></td><td>${i.name}</td>${vals.map(v=>`<td>${v||''}</td>`).join('')}<td><b>${vals.reduce((a,b)=>a+b,0)}</b></td></tr>`;}).join('')||'<tr><td colspan="15">No items available.</td></tr>'}</tbody></table>`;
}
function renderMonthlySales(items,settings,txns){
  const yearSel=$('#salesYear');
  if(yearSel){
    const years=[...new Set([currentYear(),...txns.map(t=>(t.date||'').slice(0,4)).filter(Boolean)])].sort();
    yearSel.innerHTML=years.map(y=>`<option value="${y}" ${String(y)===String(selectedSalesMonth.slice(0,4))?'selected':''}>${y}</option>`).join('');
  }
  const monthSel=$('#salesMonth');
  if(monthSel){
    monthSel.innerHTML=Array.from({length:12},(_,i)=>{const v=`${selectedSalesMonth.slice(0,4)}-${String(i+1).padStart(2,'0')}`; return `<option value="${v}" ${v===selectedSalesMonth?'selected':''}>${monthLabel(v)}</option>`;}).join('');
  }
  const entryDate=$('#monthlyEntryDate'); if(entryDate && !entryDate.value) entryDate.value=today();
  const status=monthLockStatus(selectedSalesMonth);
  const statusEl=$('#monthlyLockStatus');
  if(statusEl){statusEl.textContent=status==='open'?'Open':status==='soft'?'Soft locked / review period':'Hard locked / finalized'; statusEl.className='lockBadge '+status;}
  const q=($('#monthlySalesSearch')?.value||'').toLowerCase();
  const shown=[...items].filter(i=>[displaySku(i.sku,settings),i.sku,i.name,i.category].join(' ').toLowerCase().includes(q)).sort((a,b)=>a.sku.localeCompare(b.sku));
  const tbody=$('#monthlySalesRows');
  if(tbody){
    tbody.innerHTML=shown.map(i=>{const mtd=monthlySoldTotal(txns,selectedSalesMonth,i.sku); return `<tr data-sku="${i.sku}" data-mtd="${mtd}" data-price="${+i.price||0}"><td><span class="pill">${displaySku(i.sku,settings)}</span></td><td>${i.category||''}</td><td>${i.photoDataUrl?`<img class="thumb" src="${i.photoDataUrl}">`:''}</td><td><b>${i.name}</b></td><td>${i.quantity||0}</td><td>${money(i.price||0)}</td><td>${mtd}</td><td><input class="monthlyAdj" type="number" step="1" value=""></td><td class="projectedMonth">${mtd}</td><td><input class="monthlyNote" placeholder="Optional note"></td></tr>`;}).join('')||'<tr><td colspan="10">No matching items.</td></tr>';
    $$('#monthlySalesRows .monthlyAdj').forEach(inp=>inp.oninput=()=>{const tr=inp.closest('tr'); const mtd=+tr.dataset.mtd||0; const adj=+inp.value||0; tr.querySelector('.projectedMonth').textContent=mtd+adj; updateMonthlyImpact();});
  }
  const ledger=$('#monthlyEntryLedger');
  if(ledger){const rows=txns.filter(t=>t.type==='sold'&&(t.date||'').slice(0,7)===selectedSalesMonth).sort((a,b)=>(b.date||'').localeCompare(a.date||'')||(b.createdAt||0)-(a.createdAt||0)); ledger.innerHTML=`<table class="dataTable compactTable"><thead><tr><th>Date</th><th>SKU</th><th>Qty</th><th>Unit Price</th><th>Note</th></tr></thead><tbody>${rows.map(t=>`<tr><td>${t.date||''}</td><td>${displaySku(t.sku,settings)}</td><td>${t.quantity||0}</td><td>${money(t.unitPrice||0)}</td><td>${t.note||''}</td></tr>`).join('')||'<tr><td colspan="5">No dated sales entries for this month.</td></tr>'}</tbody></table>`;}
  const notesEl=$('#monthlyAuditNotes');
  if(notesEl){const notes=monthlyNotes(txns,awaitSafeFinance(),selectedSalesMonth); notesEl.innerHTML=notes.length?`<ul>${notes.map(n=>`<li><b>${new Date(n.at).toLocaleString()}</b><br>${n.text}</li>`).join('')}</ul>`:'<p class="muted">No audit notes recorded for this month.</p>';}
  renderYearlySalesSheet(items,settings,txns,+($('#salesYear')?.value||currentYear()),'yearlySalesSheet');
  renderYearlySalesSheet(items,settings,txns,+($('#salesYear')?.value||currentYear()),'itemsYearlySalesSheet');
  updateMonthlyImpact();
}
function awaitSafeFinance(){return [];} // render-only fallback; export uses the real finance store asynchronously.
function pendingMonthlyChanges(){
  return [...$$('#monthlySalesRows tr[data-sku]')].map(tr=>{
    const adj=Number(tr.querySelector('.monthlyAdj')?.value||0);
    const price=Number(tr.dataset.price||0);
    const mtd=Number(tr.dataset.mtd||0);
    return {sku:tr.dataset.sku,adj,price,mtd,final:mtd+adj,gross:adj*price,note:tr.querySelector('.monthlyNote')?.value||''};
  }).filter(r=>r.adj!==0);
}
function updateMonthlyImpact(){
  const el=$('#monthlyImpact'); if(!el) return;
  const rows=pendingMonthlyChanges();
  if(!rows.length){el.textContent='No pending changes.'; return;}
  const units=rows.reduce((a,r)=>a+r.adj,0), gross=rows.reduce((a,r)=>a+r.gross,0);
  el.textContent=`Pending: ${rows.length} row(s), net unit change ${units}, gross sales change ${money(gross)}.`;
}

function calcSales(txns,settings,period){const rate=+settings.commissionRate||0; const sales=txns.filter(t=>t.type==='sold'&&inPeriod(t.date,period)); const gross=sales.reduce((a,t)=>a+(+t.quantity||0)*(+t.unitPrice||0),0); const commission=gross*rate; return {gross,commission,net:gross-commission,qty:sales.reduce((a,t)=>a+(+t.quantity||0),0)};}
function calcFee(finance,type,period){return finance.filter(f=>f.type===type&&inPeriod(f.date,period)).reduce((a,f)=>a+(+f.amount||0),0);}

function calcExpenses(finance,period){return finance.filter(f=>['member_fee','fee','expense','supplies'].includes(f.type)&&inPeriod(f.date,period)).reduce((a,f)=>a+(+f.amount||0),0);}
function cogsForTransactions(txns,items,period){const start=period?periodStart(period):null; return txns.filter(t=>t.type==='sold'&&(!start||new Date(t.date||today())>=start)).reduce((a,t)=>{const item=items.find(i=>i.sku===t.sku)||{}; return a+(+t.quantity||0)*(+item.unitCost||0);},0);}
function financeTotals(items,txns,settings,finance,period){const s=calcSales(txns,settings,period); const expenses=calcExpenses(finance,period); const cogs=settings.enableCogs?cogsForTransactions(txns,items,period):0; return {...s,expenses,cogs,profit:s.net-expenses-cogs};}
function csvEscape(v){const text=String(v??''); return /[",\n]/.test(text)?`"${text.replaceAll('"','""')}"`:text;}
function downloadText(filename,text,type='text/csv'){const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([text],{type})); a.download=filename; a.click(); URL.revokeObjectURL(a.href);}
function financeRegisterRows(items,txns,settings,finance,startDate,endDate){const start=startDate?new Date(startDate):new Date('1900-01-01'); const end=endDate?new Date(endDate):new Date('2999-12-31'); const rate=+settings.commissionRate||0; const rows=[]; txns.forEach(t=>{const d=new Date(t.date||today()); if(d<start||d>end) return; const item=items.find(i=>i.sku===t.sku)||{}; if(t.type==='sold'){const gross=(+t.quantity||0)*(+t.unitPrice||0); const commission=gross*rate; rows.push({date:t.date,type:'Sale',sku:displaySku(t.sku,settings),item:item.name||t.sku,qty:+t.quantity||0,gross,commission,net:gross-commission,expense:0,cogs:settings.enableCogs?((+item.unitCost||0)*(+t.quantity||0)):0,description:t.note||''});} else if(['lost','removed','restocked','inventory_correction','price'].includes(t.type)){rows.push({date:t.date,type:t.type.replaceAll('_',' '),sku:displaySku(t.sku,settings),item:item.name||t.sku,qty:+t.quantity||0,gross:0,commission:0,net:0,expense:0,cogs:0,description:t.note||''});}}); finance.forEach(f=>{const d=new Date(f.date||today()); if(d<start||d>end) return; const isPayout=f.type==='net_check_cashed'; rows.push({date:f.date,type:isPayout?'Net sales check cashed':(f.type==='member_fee'?'Member fee':f.type==='fee'?'Other fee':f.type==='supplies'?'Supplies':'Expense'),sku:'',item:'',qty:'',gross:0,commission:0,net:isPayout?(+f.amount||0):0,expense:isPayout?0:(+f.amount||0),cogs:0,description:f.description||''});}); return rows.sort((a,b)=>(a.date||'').localeCompare(b.date||'')||String(a.type).localeCompare(String(b.type)));}
function monthlySoldTotal(txns,month,sku){return txns.filter(t=>t.type==='sold'&&t.sku===sku&&(t.date||'').slice(0,7)===month).reduce((a,t)=>a+(+t.quantity||0),0);}
function monthHasSales(txns,month){return txns.some(t=>t.type==='sold'&&(t.date||'').slice(0,7)===month);}
function latestSalesMonth(txns){const months=txns.filter(t=>t.type==='sold').map(t=>(t.date||'').slice(0,7)).filter(Boolean).sort(); return months.at(-1)||'';}
function previousMonthString(){const d=new Date(); d.setDate(1); d.setMonth(d.getMonth()-1); return d.toISOString().slice(0,7);}
function lockStatus(txns,month){const cur=currentMonth(), prev=previousMonthString(); if(month < prev) return 'hard'; if(month===prev) return 'soft'; return 'unlocked';}
async function applyTransaction(t){const items=await all('items'); const item=items.find(i=>i.sku===t.sku); if(!item) return alert('Item not found.'); t.quantity=+t.quantity||0; t.unitPrice=+t.unitPrice||item.price||0; if(['sold','lost','removed'].includes(t.type)) item.quantity=Math.max(0,(+item.quantity||0)-t.quantity); if(['restocked','inventory_correction'].includes(t.type)) item.quantity=(+item.quantity||0)+t.quantity; if(t.type==='price'){ item.previousPrice=item.price; item.price=t.unitPrice; t.quantity=0; } await put('items',item); await put('transactions',{...t,createdAt:Date.now()});}
function applyTheme(s){document.body.dataset.theme=s.themeColor||'teal'; document.body.dataset.font=s.fontChoice||'system'; document.documentElement.style.setProperty('--ui-font-size', ((+s.uiFontSize||14))+'px');}
async function render(){const items=await all('items'), transactions=await all('transactions'), settings=await getSettings(), finance=await all('finance'), audits=await all('audits'); applyTheme(settings); $('#headerTitle').textContent=settings.storeName||settings.businessName||'Co-op Inventory'; $('#subhead').textContent=`${settings.businessName||'Business'} • ${items.length.toLocaleString()} items • Member ${settings.memberNumber||'348'}`; const logo=$('#logoImg'); if(settings.logoDataUrl){logo.src=settings.logoDataUrl; logo.classList.remove('hidden');} else logo.classList.add('hidden'); renderReminder(finance); renderDashboard(items,transactions,settings,finance); renderItems(items,settings); renderMonthlySales(items,settings,transactions); renderNewItemHelpers(items); renderSelectors(items,settings); renderRestockList(items,settings); renderAuditList(items,settings); renderAuditHistory(audits,items,settings); renderLossRemoved(items,transactions,settings); renderFinances(items,transactions,settings,finance); renderPerformance(items,transactions,settings); renderSettings(settings); drawTrend(transactions,settings); drawTrendTo('performanceTrend',transactions,settings); initTooltips();}
function renderReminder(finance){const month=currentMonth(); const done=finance.some(f=>(f.type==='sales_update'||f.type==='net_check_cashed')&&(f.date||'').slice(0,7)===month); const el=$('#monthlyReminder'); el.textContent='Sales reminder: enter co-op sales as dated entries whenever you receive them. Monthly reports are finalized after the following month closes.'; el.classList.toggle('hidden',done);}
function rangeSales(txns,settings,start,end){const rate=+settings.commissionRate||0; const sales=txns.filter(t=>t.type==='sold'&&new Date(t.date||today())>=start&&new Date(t.date||today())<=end); const gross=sales.reduce((a,t)=>a+(+t.quantity||0)*(+t.unitPrice||0),0); const commission=gross*rate; return {gross,commission,net:gross-commission,qty:sales.reduce((a,t)=>a+(+t.quantity||0),0)};}
function inventorySummaryTable(txns){const periods=[['annual','Annual'],['quarterly','Current Quarter'],['monthly','Current Month']]; const rows=[['Items Sold','sold'],['Inventory Lost','lost'],['Inventory Removed','removed']]; return `<table class="dataTable summaryTable"><thead><tr><th>Action</th>${periods.map(([p,l])=>`<th>${l}</th>`).join('')}</tr></thead><tbody>${rows.map(([label,type])=>`<tr><td><b>${label}</b></td>${periods.map(([p])=>`<td>${txns.filter(t=>t.type===type&&inPeriod(t.date,p)).reduce((a,t)=>a+(+t.quantity||0),0)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;}
function salesFeesTable(txns,settings,finance){const periods=[['annual','Annual'],['quarterly','Current Quarter'],['monthly','Current Month']]; return `<table class="dataTable summaryTable"><thead><tr><th>Period</th><th>Gross Sales</th><th>Commission</th><th>Net</th><th>Items Sold</th><th>Member Fees Paid</th><th>Other Fees Paid</th></tr></thead><tbody>${periods.map(([p,l])=>{const s=calcSales(txns,settings,p); return `<tr><td><b>${l}</b></td><td>${money(s.gross)}</td><td>${money(s.commission)}</td><td>${money(s.net)}</td><td>${s.qty}</td><td>${money(calcFee(finance,'member_fee',p))}</td><td>${money(calcFee(finance,'fee',p))}</td></tr>`;}).join('')}</tbody></table>`;}
function periodDetailTable(txns,settings){const year=+($('#salesYear')?.value||currentYear()); const quarters=[[0,'Jan–Mar'],[3,'Apr–Jun'],[6,'Jul–Sep'],[9,'Oct–Dec']]; const qRows=quarters.map(([start,label])=>{const s=rangeSales(txns,settings,new Date(year,start,1),new Date(year,start+3,0)); return `<tr><td>${label}</td><td>${s.qty}</td><td>${money(s.gross)}</td><td>${money(s.net)}</td></tr>`;}).join(''); const mRows=Array.from({length:12},(_,idx)=>{const s=rangeSales(txns,settings,new Date(year,idx,1),new Date(year,idx+1,0)); return `<tr><td>${new Date(year,idx,1).toLocaleString(undefined,{month:'short'})}</td><td>${s.qty}</td><td>${money(s.gross)}</td><td>${money(s.net)}</td></tr>`;}).join(''); return `<h3>${year} Quarters</h3><table class="dataTable summaryTable"><thead><tr><th>Quarter</th><th>Items Sold</th><th>Gross</th><th>Net</th></tr></thead><tbody>${qRows}</tbody></table><h3>${year} Months</h3><table class="dataTable summaryTable"><thead><tr><th>Month</th><th>Items Sold</th><th>Gross</th><th>Net</th></tr></thead><tbody>${mRows}</tbody></table>`;}
function renderDashboard(items,txns,settings,finance){$('#kpis').innerHTML=salesFeesTable(txns,settings,finance); $('#inventoryKpis').innerHTML=inventorySummaryTable(txns); $('#periodDetail').innerHTML=periodDetailTable(txns,settings); renderReorders(items,txns,settings); renderRecentActivity(txns,finance);}
function renderItems(items,settings){
  const q=($('#search')?.value||'').toLowerCase();
  const shown=items.filter(i=>[displaySku(i.sku,settings),i.sku,i.name,i.category].join(' ').toLowerCase().includes(q)).sort((a,b)=>a.sku.localeCompare(b.sku));
  const cogsCol=settings.enableCogs?'<th>Unit Cost</th>':'';
  const table=$('#itemRows')?.closest('table');
  const head=table?.querySelector('thead tr');
  if(head) head.innerHTML=`<th>SKU</th><th>Category</th><th>Photo</th><th>Name</th><th>Target</th><th>On Shelf</th><th>Current Price</th><th>Previous Price</th>${cogsCol}<th>Lead Time</th>`;
  $('#itemRows').innerHTML=shown.map(i=>`<tr class="${i.quantity<=0?'outRow':i.quantity<i.targetStock?'lowRow':''}" data-sku="${i.sku}"><td><span class="pill">${displaySku(i.sku,settings)}</span></td><td>${i.category||''}</td><td>${i.photoDataUrl?`<img class="thumb" src="${i.photoDataUrl}" alt="${i.name}">`:`<span class="muted">No photo</span>`}<br><label class="miniFile">${i.photoDataUrl?'Replace photo':'Add photo'}<input class="itemPhotoUpdate" type="file" accept="image/*"></label></td><td><b>${i.name}</b></td><td><input class="targetEdit" type="number" min="0" step="1" value="${i.targetStock||0}"></td><td>${i.quantity||0}</td><td>${money(i.price)}</td><td>${i.previousPrice?money(i.previousPrice):''}</td>${settings.enableCogs?`<td><input class="unitCostEdit" type="number" min="0" step="0.01" value="${+i.unitCost||0}"></td>`:''}<td>${i.leadDays||0} days</td></tr>`).join('')||`<tr><td colspan="${settings.enableCogs?10:9}">No matching items.</td></tr>`;
  $$('#itemRows .targetEdit').forEach(inp=>{inp.onchange=async()=>{const sku=inp.closest('tr').dataset.sku; const item=(await all('items')).find(i=>i.sku===sku); if(item){item.targetStock=+inp.value||0; await put('items',item); await render();}}});
  $$('#itemRows .unitCostEdit').forEach(inp=>{inp.onchange=async()=>{const sku=inp.closest('tr').dataset.sku; const item=(await all('items')).find(i=>i.sku===sku); if(item){item.unitCost=+inp.value||0; await put('items',item); await render();}}});
  $$('#itemRows .itemPhotoUpdate').forEach(inp=>{inp.onchange=async()=>{const file=inp.files?.[0]; if(!file) return; const sku=inp.closest('tr').dataset.sku; const item=(await all('items')).find(i=>i.sku===sku); if(item){item.photoDataUrl=await imageToDataUrl(file); await put('items',item); await render();}}});
}
function renderNewItemHelpers(items){const f=$('#itemForm'); if(!f) return; const n=nextSku(items); $('#nextSkuHint').textContent=f.sku.value.trim()? '' : `Next suggested SKU: ${n}`; $('#categoryList').innerHTML=[...new Set(items.map(i=>i.category).filter(Boolean))].sort().map(c=>`<option value="${c}"></option>`).join('');}
function renderSelectors(items,settings){const sel=$('#txForm select[name=sku]'); if(!sel) return; const old=sel.value; sel.innerHTML=[...items].sort((a,b)=>a.sku.localeCompare(b.sku)).map(i=>`<option value="${i.sku}">${displaySku(i.sku,settings)} — ${i.name}</option>`).join(''); if(old) sel.value=old; $('#txForm input[name=date]').value ||= today(); prefillUpdateItem();}
async function prefillUpdateItem(){const f=$('#txForm'); if(!f) return; const item=(await all('items')).find(i=>i.sku===f.sku.value); if(!item) return; if(!f.quantity.dataset.userEdited) f.quantity.value=1; if(!f.unitPrice.dataset.userEdited) f.unitPrice.value=(+item.price||0).toFixed(2);}
function quantityOptions(v=0){return Array.from({length:51},(_,i)=>`<option value="${i}" ${i===v?'selected':''}>${i}</option>`).join('');}
function updateRestockPreview(tr){const cur=+tr.dataset.current||0, target=+tr.dataset.target||0, add=+tr.querySelector('.restockAdded').value||0, newQ=cur+add; tr.querySelector('.newQty').textContent=newQ; const targetCell=tr.querySelector('.targetStatus'); targetCell.textContent=target; targetCell.className='targetStatus '+(newQ>=target?'good':'bad');}
function renderRestockList(items,settings){const rd=$('#restockDate'); if(rd && !rd.value) rd.value=today(); const q=($('#restockSearch')?.value||'').toLowerCase(); const shown=items.filter(i=>[displaySku(i.sku,settings),i.sku,i.name,i.category].join(' ').toLowerCase().includes(q)).sort((a,b)=>a.sku.localeCompare(b.sku)); $('#restockRows').innerHTML=shown.map(i=>`<tr data-sku="${i.sku}" data-current="${i.quantity||0}" data-target="${i.targetStock||0}"><td><span class="pill">${displaySku(i.sku,settings)}</span></td><td>${i.category||''}</td><td>${i.photoDataUrl?`<img class="thumb" src="${i.photoDataUrl}">`:''}</td><td><b>${i.name}</b></td><td>${i.quantity||0}</td><td><select class="restockAdded">${quantityOptions(0)}</select></td><td class="newQty">${i.quantity||0}</td><td class="targetStatus">${i.targetStock||0}</td></tr>`).join('')||'<tr><td colspan="8">No matching items.</td></tr>'; $$('#restockRows tr').forEach(tr=>{const s=tr.querySelector('.restockAdded'); if(s){s.onchange=()=>updateRestockPreview(tr); updateRestockPreview(tr);}});}
function renderReorders(items,txns,settings){const cutoff=new Date(); cutoff.setMonth(cutoff.getMonth()-12); const sales=txns.filter(t=>t.type==='sold'&&new Date(t.date||today())>=cutoff); const now=new Date(); const rows=items.map(i=>{const itemSales=sales.filter(t=>t.sku===i.sku); const qty=itemSales.reduce((a,t)=>a+(+t.quantity||0),0); const months=new Set(itemSales.map(t=>(t.date||'').slice(0,7))).size||1; const monthly=qty/Math.min(12,months); const daily=monthly/30.4; const lead=+i.leadDays||35; const leadNeed=Math.ceil(daily*lead); const reorderAt=Math.max(1,leadNeed); const suggested=Math.max(0,(+i.targetStock||0)-(+i.quantity||0)+leadNeed); const daysUntilReorder=daily>0?Math.max(0,((+i.quantity||0)-reorderAt)/daily):0; const makeDate=new Date(now); makeDate.setDate(now.getDate()+Math.floor(daysUntilReorder)); return {...i,monthly,reorderAt,suggested,makeBy:makeDate.toISOString().slice(0,10)};}).filter(r=>r.quantity<=r.reorderAt||r.suggested>0).sort((a,b)=>b.suggested-a.suggested).slice(0,20); $('#reorders').innerHTML=`<table class="dataTable"><thead><tr><th>SKU</th><th>Item</th><th>On Shelf</th><th>Average Sales / Month</th><th>Reorder</th><th>Lead Time Days</th><th>Manufacture By</th></tr></thead><tbody>${rows.map(r=>`<tr><td><span class="pill">${displaySku(r.sku,settings)}</span></td><td><b>${r.name}</b></td><td>${r.quantity||0}</td><td>${r.monthly.toFixed(1)}</td><td><b>Make ${r.suggested}</b><br><span class="muted">reorder at ${r.reorderAt}</span></td><td>${r.leadDays||35}</td><td>${r.makeBy}</td></tr>`).join('')||'<tr><td colspan="7">No immediate restock flags based on current assumptions.</td></tr>'}</tbody></table><p class="muted">Average sales per month uses up to the most recent 12 months of sales history. If less history exists, it uses the months currently recorded. Manufacture-by dates are estimated from shelf quantity, reorder point, and lead time.</p>`;}
function renderAuditList(items,settings){const auditDate=$('#auditDate'); if(auditDate && !auditDate.value) auditDate.value=today(); const q=($('#auditSearch')?.value||'').toLowerCase(); const shown=items.filter(i=>[displaySku(i.sku,settings),i.sku,i.name,i.category].join(' ').toLowerCase().includes(q)).sort((a,b)=>a.sku.localeCompare(b.sku)); $('#auditRows').innerHTML=shown.map(i=>`<tr data-sku="${i.sku}"><td><span class="pill">${displaySku(i.sku,settings)}</span></td><td>${i.category||''}</td><td>${i.photoDataUrl?`<img class="thumb" src="${i.photoDataUrl}">`:''}</td><td><b>${i.name}</b></td><td>${i.quantity||0}</td><td><label class="matchLabel"><input class="auditMatch" data-expected="${i.quantity||0}" type="checkbox"> <span>Matches</span></label></td><td><input class="auditActual" data-expected="${i.quantity||0}" type="number" min="0" step="1" placeholder="Only if different"></td><td><select class="auditShortage"><option value="">Choose only if short</option><option value="lost">Lost</option><option value="removed">Removed</option></select></td></tr>`).join('')||'<tr><td colspan="8">No matching items.</td></tr>'; $$('#auditRows .auditMatch').forEach(chk=>chk.onchange=()=>{const row=chk.closest('tr'), inp=row.querySelector('.auditActual'), sel=row.querySelector('.auditShortage'); inp.disabled=chk.checked; sel.disabled=chk.checked; if(chk.checked) inp.value='';});}
function renderAuditHistory(audits,items,settings){const el=$('#auditHistory'); if(!el) return; const recent=[...audits].sort((a,b)=>(b.date||'').localeCompare(a.date||'')).slice(0,24); el.innerHTML=`<table class="dataTable"><thead><tr><th>Date</th><th>Confirmed</th><th>Adjusted</th><th>Unverified</th><th>Details</th></tr></thead><tbody>${recent.map(a=>`<tr><td>${a.date||''}</td><td>${a.confirmed||0}</td><td>${a.adjusted||0}</td><td>${a.skipped||0}</td><td>${(a.rows||[]).filter(r=>r.status!=='matched').slice(0,12).map(r=>`${displaySku(r.sku,settings)}: ${r.expected}→${r.actual??'blank'} ${r.type||''}`).join('<br>')||'<span class="muted">All visible items matched or were confirmed.</span>'}</td></tr>`).join('')||'<tr><td colspan="5">No saved inventory checks yet.</td></tr>'}</tbody></table>`;}
function renderLossRemoved(items,txns,settings){const lostRemoved=txns.filter(t=>t.type==='lost'||t.type==='removed').sort((a,b)=>(b.date||'').localeCompare(a.date||'')); $('#lossSummary').innerHTML=inventorySummaryTable(txns); $('#lossRows').innerHTML=lostRemoved.map(t=>{const item=items.find(i=>i.sku===t.sku)||{}; return `<tr><td>${t.date||''}</td><td><span class="pill">${displaySku(t.sku,settings)}</span></td><td>${item.category||''}</td><td>${item.photoDataUrl?`<img class="thumb" src="${item.photoDataUrl}">`:''}</td><td>${item.name||t.sku}</td><td>${t.type}</td><td>${t.quantity||0}</td><td>${money((+t.quantity||0)*(+t.unitPrice||item.price||0))}</td><td>${t.note||''}</td></tr>`;}).join('')||'<tr><td colspan="9">No lost or removed inventory recorded yet.</td></tr>';}
function renderFinances(items,txns,settings,finance){
  const summary=$('#financeSummary');
  if(summary){
    const periods=[['annual','Annual'],['quarterly','Current Quarter'],['monthly','Current Month']];
    summary.innerHTML=`<table class="dataTable summaryTable"><thead><tr><th>Period</th><th>Gross Sales</th><th>Commission</th><th>Net Sales</th><th>Expenses</th>${settings.enableCogs?'<th>COGS</th>':''}<th>Estimated Profit</th><th>Items Sold</th></tr></thead><tbody>${periods.map(([p,label])=>{const t=financeTotals(items,txns,settings,finance,p); return `<tr><td><b>${label}</b></td><td>${money(t.gross)}</td><td>${money(t.commission)}</td><td>${money(t.net)}</td><td>${money(t.expenses)}</td>${settings.enableCogs?`<td>${money(t.cogs)}</td>`:''}<td><b>${money(t.profit)}</b></td><td>${t.qty}</td></tr>`;}).join('')}</tbody></table><h3>Quarter and Month Detail</h3>${periodDetailTable(txns,settings)}`;
  }
  const sales=$('#financeSalesLedger');
  if(sales){const rows=txns.filter(t=>t.type==='sold').sort((a,b)=>(b.date||'').localeCompare(a.date||'')).slice(0,300); sales.innerHTML=`<table class="dataTable compactTable"><thead><tr><th>Date</th><th>SKU</th><th>Item</th><th>Qty</th><th>Unit Price</th><th>Gross</th><th>Commission</th><th>Net</th><th>Note</th></tr></thead><tbody>${rows.map(t=>{const item=items.find(i=>i.sku===t.sku)||{}; const gross=(+t.quantity||0)*(+t.unitPrice||0), comm=gross*(+settings.commissionRate||0); return `<tr><td>${t.date||''}</td><td><span class="pill">${displaySku(t.sku,settings)}</span></td><td>${item.name||t.sku}</td><td>${t.quantity||0}</td><td>${money(t.unitPrice||0)}</td><td>${money(gross)}</td><td>${money(comm)}</td><td>${money(gross-comm)}</td><td>${t.note||''}</td></tr>`;}).join('')||'<tr><td colspan="9">No sales entries yet.</td></tr>'}</tbody></table>`;}
  const expense=$('#financeExpenseLedger');
  if(expense){const rows=[...finance].sort((a,b)=>(b.date||'').localeCompare(a.date||'')); expense.innerHTML=`<table class="dataTable compactTable"><thead><tr><th>Date</th><th>Type</th><th>Amount</th><th>Description</th></tr></thead><tbody>${rows.map(f=>`<tr><td>${f.date||''}</td><td>${f.type||''}</td><td>${money(f.amount||0)}</td><td>${f.description||''}</td></tr>`).join('')||'<tr><td colspan="4">No finance entries yet.</td></tr>'}</tbody></table>`;}
  const profit=$('#financeProfitView');
  if(profit){const months=[...new Set([...txns.filter(t=>t.type==='sold').map(t=>(t.date||'').slice(0,7)),...finance.map(f=>(f.date||'').slice(0,7))].filter(Boolean))].sort(); profit.innerHTML=`<table class="dataTable summaryTable"><thead><tr><th>Month</th><th>Gross</th><th>Commission</th><th>Net Sales</th><th>Expenses</th>${settings.enableCogs?'<th>COGS</th>':''}<th>Estimated Profit</th></tr></thead><tbody>${months.map(m=>{const start=new Date(+m.slice(0,4),+m.slice(5)-1,1), end=new Date(+m.slice(0,4),+m.slice(5),0); const sales=rangeSales(txns,settings,start,end); const expenses=finance.filter(f=>['member_fee','fee','expense','supplies'].includes(f.type)&&new Date(f.date||today())>=start&&new Date(f.date||today())<=end).reduce((a,f)=>a+(+f.amount||0),0); const cogs=settings.enableCogs?txns.filter(t=>t.type==='sold'&&(t.date||'').slice(0,7)===m).reduce((a,t)=>{const item=items.find(i=>i.sku===t.sku)||{}; return a+(+t.quantity||0)*(+item.unitCost||0);},0):0; return `<tr><td>${monthLabel(m)}</td><td>${money(sales.gross)}</td><td>${money(sales.commission)}</td><td>${money(sales.net)}</td><td>${money(expenses)}</td>${settings.enableCogs?`<td>${money(cogs)}</td>`:''}<td><b>${money(sales.net-expenses-cogs)}</b></td></tr>`;}).join('')||'<tr><td colspan="7">No financial history yet.</td></tr>'}</tbody></table>`;}
  renderFinanceRegisterPreview(items,txns,settings,finance);
}
function renderFinanceRegisterPreview(items,txns,settings,finance){const target=$('#financeRegisterPreview'); if(!target) return; const start=$('#registerStart')?.value||`${currentYear()}-01-01`; const end=$('#registerEnd')?.value||today(); if($('#registerStart')&&!$('#registerStart').value) $('#registerStart').value=start; if($('#registerEnd')&&!$('#registerEnd').value) $('#registerEnd').value=end; const rows=financeRegisterRows(items,txns,settings,finance,start,end); target.innerHTML=`<table class="dataTable compactTable"><thead><tr><th>Date</th><th>Type</th><th>SKU</th><th>Item</th><th>Qty</th><th>Gross</th><th>Commission</th><th>Net/Payout</th><th>Expense</th>${settings.enableCogs?'<th>COGS</th>':''}<th>Description</th></tr></thead><tbody>${rows.slice(-200).reverse().map(r=>`<tr><td>${r.date}</td><td>${r.type}</td><td>${r.sku}</td><td>${r.item}</td><td>${r.qty}</td><td>${money(r.gross)}</td><td>${money(r.commission)}</td><td>${money(r.net)}</td><td>${money(r.expense)}</td>${settings.enableCogs?`<td>${money(r.cogs)}</td>`:''}<td>${r.description}</td></tr>`).join('')||'<tr><td colspan="11">No register rows in this date range.</td></tr>'}</tbody></table>`;}
function renderPerformance(items,txns,settings){const perf=$('#performanceSummary'); if(!perf) return; const months=[...new Set(txns.filter(t=>t.type==='sold').map(t=>(t.date||'').slice(0,7)).filter(Boolean))].sort(); const rows=months.map((m,i)=>{const s=rangeSales(txns,settings,new Date(+m.slice(0,4),+m.slice(5)-1,1),new Date(+m.slice(0,4),+m.slice(5),0)); const prev=i?rangeSales(txns,settings,new Date(+months[i-1].slice(0,4),+months[i-1].slice(5)-1,1),new Date(+months[i-1].slice(0,4),+months[i-1].slice(5),0)):null; const netChange=prev&&prev.net?((s.net-prev.net)/prev.net*100):null; const itemChange=prev?(s.qty-prev.qty):null; return `<tr><td>${monthLabel(m)}</td><td>${s.qty}</td><td>${itemChange===null?'—':itemChange}</td><td>${money(s.gross)}</td><td>${money(s.net)}</td><td>${netChange===null?'—':netChange.toFixed(1)+'%'}</td></tr>`;}).join(''); perf.innerHTML=`<table class="dataTable summaryTable"><thead><tr><th>Month</th><th>Items Sold</th><th>Items Sold Change</th><th>Gross</th><th>Net</th><th>Net Change</th></tr></thead><tbody>${rows||'<tr><td colspan="6">No sales history yet.</td></tr>'}</tbody></table>`; const salesBySku={}; txns.filter(t=>t.type==='sold').forEach(t=>{salesBySku[t.sku]=(salesBySku[t.sku]||0)+(+t.quantity||0);}); $('#itemPerformance').innerHTML=`<table class="dataTable"><thead><tr><th>SKU</th><th>Item</th><th>Total Sold</th><th>On Shelf</th><th>Target</th></tr></thead><tbody>${[...items].sort((a,b)=>(salesBySku[b.sku]||0)-(salesBySku[a.sku]||0)).map(i=>`<tr><td><span class="pill">${displaySku(i.sku,settings)}</span></td><td>${i.name}</td><td>${salesBySku[i.sku]||0}</td><td>${i.quantity||0}</td><td>${i.targetStock||0}</td></tr>`).join('')}</tbody></table>`; renderYearlySalesSheet(items,settings,txns,+($('#salesYear')?.value||currentYear()),'performanceYearlySalesSheet');}
function renderSettings(s){const f=$('#settingsForm'); if(!f) return; f.businessName.value=s.businessName||''; f.storeName.value=s.storeName||''; f.memberNumber.value=s.memberNumber||'348'; f.commissionRatePercent.value=((+s.commissionRate||0)*100).toFixed(2); f.semiannualMemberFee.value=s.semiannualMemberFee??250; f.memberFeeDate.value ||= today(); f.otherFeeDate.value ||= today(); f.enableCogs.checked=!!s.enableCogs; f.themeColor.value=s.themeColor||'teal'; f.fontChoice.value=s.fontChoice||'system'; f.uiFontSize.value=s.uiFontSize||14; f.pdfFontSize.value=s.pdfFontSize||9;}
function drawTrend(txns,s){drawTrendTo('trend',txns,s);}
function renderRecentActivity(txns,finance){
  const el=$('#recentActivity'); if(!el) return;
  const acts=[...txns.map(t=>({date:t.date,at:t.createdAt||new Date(t.date||today()).getTime(),label:`${t.type} ${t.quantity??''} of ${t.sku||''}`,note:t.note||''})),...finance.map(f=>({date:f.date,at:f.createdAt||new Date(f.date||today()).getTime(),label:`${f.type}: ${money(f.amount||0)}`,note:f.description||''}))].sort((a,b)=>b.at-a.at).slice(0,15);
  el.innerHTML=`<table class="dataTable compactTable"><thead><tr><th>Date</th><th>Activity</th><th>Note</th></tr></thead><tbody>${acts.map(a=>`<tr><td>${a.date||''}</td><td>${a.label}</td><td>${a.note||''}</td></tr>`).join('')||'<tr><td colspan="3">No recent activity yet.</td></tr>'}</tbody></table>`;
}

function initTooltips(){
  let bubble=document.querySelector('.tooltipBubble');
  if(!bubble){bubble=document.createElement('div'); bubble.className='tooltipBubble hidden'; document.body.appendChild(bubble);}
  function show(el){const text=el.getAttribute('title')||el.dataset.tip||''; if(!text) return; bubble.textContent=text; bubble.classList.remove('hidden'); const r=el.getBoundingClientRect(); const top=Math.min(window.innerHeight-70, r.bottom+8); const left=Math.min(window.innerWidth-260, Math.max(10,r.left)); bubble.style.top=top+'px'; bubble.style.left=left+'px';}
  function hide(){bubble.classList.add('hidden');}
  document.querySelectorAll('.tip').forEach(el=>{if(el.dataset.tipInit) return; el.dataset.tipInit='1'; el.dataset.tip=el.getAttribute('title')||el.dataset.tip||''; el.addEventListener('mouseenter',()=>show(el)); el.addEventListener('mouseleave',hide); el.addEventListener('click',e=>{e.preventDefault(); e.stopPropagation(); bubble.classList.contains('hidden')?show(el):hide();});});
  document.addEventListener('click',e=>{if(!e.target.classList?.contains('tip')) hide();},{once:true});
}
function pdfFont(settings){return Math.max(8,Math.min(12,+settings.pdfFontSize||9));}
function printWindow(title,bodyHtml,settings){const size=pdfFont(settings); const html=`<!doctype html><title>${title}</title><style>body{font-family:Arial,sans-serif;margin:32px;color:#111}h1{font-size:22px}h2{font-size:16px;margin-top:20px}table{border-collapse:collapse;width:100%;page-break-inside:auto}tr{page-break-inside:avoid}td,th{border:1px solid #bbb;padding:5px;text-align:left;font-size:${size}px}th{background:#f3f4f6}.box{border:1px solid #bbb;min-width:22px;height:14px;display:inline-block}.pageBreak{page-break-before:always}.twoCol{display:grid;grid-template-columns:1fr 1fr;gap:14px;align-items:start}.compactPrint td,.compactPrint th{padding:2px 3px;font-size:${Math.max(7,size-1)}px}.compactPrint .name{max-width:130px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}@media print{@page{size:landscape;margin:0.35in}body{margin:14px}.twoCol{grid-template-columns:1fr 1fr}}</style><h1>${title}</h1>${bodyHtml}<script>window.print()<\/script>`; const w=window.open('','_blank'); w.document.write(html); w.document.close();}
function drawTrendTo(id,txns,s){const c=$('#'+id); if(!c) return; const cssW=Math.max(320,c.clientWidth||c.closest('.card')?.clientWidth||800); const ctx=c.getContext('2d'), w=c.width=cssW*devicePixelRatio, h=c.height=180*devicePixelRatio; c.style.width=cssW+'px'; c.style.height='180px'; ctx.clearRect(0,0,w,h); const by={}; txns.filter(t=>t.type==='sold').forEach(t=>{const m=(t.date||today()).slice(0,7); by[m]=(by[m]||0)+(+t.quantity||0)*(+t.unitPrice||0)*(1-(+s.commissionRate||0));}); const keys=Object.keys(by).sort().slice(-12), vals=keys.map(k=>by[k]), max=Math.max(1,...vals); if(!keys.length){ctx.font=`${13*devicePixelRatio}px system-ui`; ctx.fillText('No sales trend data yet.',15*devicePixelRatio,50*devicePixelRatio); return;} ctx.lineWidth=3*devicePixelRatio; ctx.beginPath(); vals.forEach((v,i)=>{const x=(i/(Math.max(1,vals.length-1)))*(w-30*devicePixelRatio)+15*devicePixelRatio, y=h-20*devicePixelRatio-(v/max)*(h-45*devicePixelRatio); i?ctx.lineTo(x,y):ctx.moveTo(x,y);}); ctx.stroke(); ctx.font=`${11*devicePixelRatio}px system-ui`; keys.forEach((k,i)=>{const x=(i/(Math.max(1,keys.length-1)))*(w-30*devicePixelRatio)+5*devicePixelRatio; ctx.fillText(k.slice(5),x,h-4*devicePixelRatio);});}
$$('.tab').forEach(b=>b.onclick=()=>{$$('.tab,.panel').forEach(x=>x.classList.remove('active')); b.classList.add('active'); $('#'+b.dataset.tab).classList.add('active'); render();});
$$('.subtab').forEach(b=>b.onclick=()=>{$$('.subtab').forEach(x=>x.classList.remove('active')); $$('#update .subpanel').forEach(x=>x.classList.remove('active')); b.classList.add('active'); $('#'+b.dataset.subtab)?.classList.add('active'); $(`[data-pane="${b.dataset.subtab}"]`)?.classList.add('active');});
$$('.itemSubtab').forEach(b=>b.onclick=()=>{$$('.itemSubtab,.itemPane').forEach(x=>x.classList.remove('active')); b.classList.add('active'); $('#'+b.dataset.itempane).classList.add('active'); render();});
$$('.auditSubtab').forEach(b=>b.onclick=()=>{$$('.auditSubtab,.auditPane').forEach(x=>x.classList.remove('active')); b.classList.add('active'); $('#'+b.dataset.auditpane).classList.add('active'); render();});
$$('.performanceSubtab').forEach(b=>b.onclick=()=>{$$('.performanceSubtab,.performancePane').forEach(x=>x.classList.remove('active')); b.classList.add('active'); $('#'+b.dataset.performancepane).classList.add('active'); render();});
$$('.financeSubtab').forEach(b=>b.onclick=()=>{$$('.financeSubtab,.financePane').forEach(x=>x.classList.remove('active')); b.classList.add('active'); $('#'+b.dataset.financepane).classList.add('active'); render();});
$('#search').oninput=render; $('#monthlySalesSearch').oninput=render; $('#itemForm input[name=sku]').oninput=async()=>renderNewItemHelpers(await all('items'));
$('#itemForm').onsubmit=async e=>{e.preventDefault(); const items=await all('items'); const o=Object.fromEntries(new FormData(e.target)); o.sku=normalizeItemNumber(o.sku||nextSku(items)); ['quantity','price','targetStock','leadDays'].forEach(k=>o[k]=+o[k]||0); o.previousPrice=null; o.photoDataUrl=await imageToDataUrl(e.target.photo.files[0]); await put('items',o); e.target.reset(); await render();};

async function exportCurrentInventoryPdf(){const items=await all('items'), settings=await getSettings(); const sorted=[...items].sort((a,b)=>a.sku.localeCompare(b.sku)); const mid=Math.ceil(sorted.length/2); const table=(arr)=>`<table class="compactPrint"><thead><tr><th>SKU</th><th>Cat.</th><th>Name</th><th>Exp.</th><th>Match</th><th>Actual</th><th>Lost</th><th>Removed</th></tr></thead><tbody>${arr.map(i=>`<tr><td>${displaySku(i.sku,settings)}</td><td>${i.category||''}</td><td class="name">${i.name}</td><td>${i.quantity||0}</td><td><span class="box"></span></td><td></td><td><span class="box"></span></td><td><span class="box"></span></td></tr>`).join('')}</tbody></table>`; const body=`<p>Inventory date: ____________________ &nbsp;&nbsp; Conducted by: ____________________</p><div class="twoCol">${table(sorted.slice(0,mid))}${table(sorted.slice(mid))}</div>`; printWindow('Printable Inventory Check Form',body,settings);}
async function exportAuditHistoryPdf(){const audits=await all('audits'), settings=await getSettings(); const rows=[...audits].sort((a,b)=>(b.date||'').localeCompare(a.date||'')).map(a=>{const changed=(a.rows||[]).filter(r=>r.status!=='matched'); return `<h2>Inventory Check: ${a.date||''}</h2><p><b>Matched items:</b> ${a.confirmed||0} &nbsp; <b>Changed items:</b> ${a.adjusted||0} &nbsp; <b>Unverified:</b> ${a.skipped||0}</p><table><thead><tr><th>SKU</th><th>Expected</th><th>Actual</th><th>Reason / Result</th><th>Qty Change</th></tr></thead><tbody>${changed.map(r=>`<tr><td>${displaySku(r.sku,settings)}</td><td>${r.expected??''}</td><td>${r.actual??''}</td><td>${r.reason||r.type||r.status||''}</td><td>${r.quantity||''}</td></tr>`).join('')||'<tr><td colspan="5">No changes recorded; checked items matched system inventory.</td></tr>'}</tbody></table>`}).join('<div class="pageBreak"></div>')||'<p>No inventory checks saved.</p>'; printWindow('Inventory History Report',rows,settings);}
async function exportYearlySalesPdf(targetId='yearlySalesSheet'){const items=await all('items'), txns=await all('transactions'), settings=await getSettings(); const year=+($('#salesYear')?.value||currentYear()); const months=Array.from({length:12},(_,i)=>`${year}-${String(i+1).padStart(2,'0')}`); const rows=[...items].sort((a,b)=>a.sku.localeCompare(b.sku)).map(i=>{const vals=months.map(m=>monthlySoldTotal(txns,m,i.sku)); return `<tr><td>${displaySku(i.sku,settings)}</td><td>${i.name}</td>${vals.map(v=>`<td>${v||''}</td>`).join('')}<td><b>${vals.reduce((a,b)=>a+b,0)}</b></td></tr>`;}).join(''); const body=`<table><thead><tr><th>SKU</th><th>Item</th>${months.map(m=>`<th>${new Date(year,+m.slice(5)-1,1).toLocaleString(undefined,{month:'short'})}</th>`).join('')}<th>Year Total</th></tr></thead><tbody>${rows}</tbody></table>`; printWindow(`${year} Yearly Sales Sheet`,body,settings);}
$('#reviewMonthlySales').onclick=()=>{
  const rows=pendingMonthlyChanges();
  if(!rows.length) return alert('No pending monthly changes to review.');
  const units=rows.reduce((a,r)=>a+r.adj,0), gross=rows.reduce((a,r)=>a+r.gross,0);
  alert(`Pending dated sales entries:\n\nRows changed: ${rows.length}\nNet unit change: ${units}\nGross sales change: ${money(gross)}\n\nUse Save sales entry to commit these entries.`);
};
$('#exportMonthlyPdf').onclick=async()=>{
  const month=selectedSalesMonth, items=await all('items'), txns=await all('transactions'), finance=await all('finance'), settings=await getSettings();
  const monthTx=txns.filter(t=>(t.date||'').slice(0,7)===month && t.type==='sold');
  const rows=items.sort((a,b)=>a.sku.localeCompare(b.sku)).map(i=>{const qty=monthlySoldTotal(txns,month,i.sku); return qty?`<tr><td>${displaySku(i.sku,settings)}</td><td>${i.name}</td><td>${qty}</td><td>${money(i.price)}</td><td>${money(qty*(+i.price||0))}</td></tr>`:''}).join('');
  const lostRows=txns.filter(t=>t.type==='lost'&&(t.date||'').slice(0,7)===month).map(t=>`<tr><td>${t.date||''}</td><td>${t.sku||''}</td><td>${t.quantity||0}</td><td>${t.note||''}</td></tr>`).join('');
  const removedRows=txns.filter(t=>t.type==='removed'&&(t.date||'').slice(0,7)===month).map(t=>`<tr><td>${t.date||''}</td><td>${t.sku||''}</td><td>${t.quantity||0}</td><td>${t.note||''}</td></tr>`).join('');
  const notes=monthlyNotes(txns,finance,month).map(n=>`<li><b>${new Date(n.at).toLocaleString()}</b><br>${n.text}</li>`).join('')||'<li>No audit notes recorded.</li>';
  const gross=monthTx.reduce((a,t)=>a+(+t.quantity||0)*(+t.unitPrice||0),0), commission=gross*(+settings.commissionRate||0);
  const body=`<p>${settings.businessName||''} ${settings.storeName?'- '+settings.storeName:''}</p><div><b>Gross:</b> ${money(gross)} &nbsp; <b>Commission:</b> ${money(commission)} &nbsp; <b>Net:</b> ${money(gross-commission)}</div><h2>Item Sales</h2><table><thead><tr><th>SKU</th><th>Item</th><th>Sold</th><th>Unit Price</th><th>Gross</th></tr></thead><tbody>${rows||'<tr><td colspan="5">No sales recorded.</td></tr>'}</tbody></table><h2>Lost Inventory</h2><table><thead><tr><th>Date</th><th>SKU</th><th>Qty</th><th>Note</th></tr></thead><tbody>${lostRows||'<tr><td colspan="4">No lost inventory recorded.</td></tr>'}</tbody></table><h2>Removed Inventory</h2><table><thead><tr><th>Date</th><th>SKU</th><th>Qty</th><th>Note</th></tr></thead><tbody>${removedRows||'<tr><td colspan="4">No removed inventory recorded.</td></tr>'}</tbody></table><h2>Audit Notes</h2><ul>${notes}</ul>`;
  printWindow(`${monthLabel(month)} Sales Report`,body,settings);
};
$('#applyMonthlySales').onclick=async()=>{
  const month=selectedSalesMonth;
  const status=lockStatus(await all('transactions'),month);
  const defaultNote=$('#monthlyDefaultNote').value.trim();
  const entryDate=$('#salesEntryDate')?.value||entryDateForMonth(month);
  if(entryDate.slice(0,7)!==month) return alert('The sales entry date must fall inside the selected report month.');
  const pending=pendingMonthlyChanges();
  if(!pending.length) return alert('No dated sales entries or corrections were entered.');
  const invalid=pending.find(r=>r.final<0); if(invalid) return alert(`Correction for ${invalid.sku} would make monthly sold negative.`);
  if((status==='soft'||status==='hard') && !defaultNote && pending.some(r=>!r.note)) return alert(`${status==='hard'?'Hard':'Soft'}-locked entries require a note for the official record.`);
  if(status==='soft' && !confirm('This month is in the soft-lock review period. Adding or correcting entries may affect inventory, sales totals, commissions, and tax records. Continue?')) return;
  if(status==='hard'){
    if(!$('#hardLockAck')?.checked) return alert('This month is hard locked. Check the acknowledgement before saving a correction.');
    if(!confirm('Hard-locked correction: this will create an official dated adjustment entry and update inventory, sales totals, commissions, and reports. Continue?')) return;
  }
  const units=pending.reduce((a,r)=>a+r.adj,0), gross=pending.reduce((a,r)=>a+r.gross,0);
  if(!confirm(`Review before saving:\n\nReport month: ${monthLabel(month)}\nEntry date: ${entryDate}\nRows changed: ${pending.length}\nNet unit change: ${units}\nGross sales change: ${money(gross)}\n\nSave these dated sales entries?`)) return;
  let rows=0;
  for(const r of pending){const note=r.note||defaultNote||`Dated sales entry for ${entryDate}`; await applyTransaction({date:entryDate,sku:r.sku,type:'sold',quantity:r.adj,unitPrice:r.price,note:`${status==='hard'?'HARD-LOCK CORRECTION: ':status==='soft'?'SOFT-LOCK ENTRY/CORRECTION: ':''}${note}`}); rows++;}
  if(rows>0){await put('finance',{date:entryDate,type:'sales_update',amount:0,description:`Dated sales entries saved for ${entryDate}: net ${units} units, ${money(gross)} gross adjustment${status==='hard'?' (hard-lock correction)':''}${defaultNote?' | Default note: '+defaultNote:''}`,createdAt:Date.now()}); alert(`Sales entries saved for ${entryDate}. Net adjustment: ${units} units across ${rows} item${rows===1?'':'s'}.`);}
  await render();
};
$('#salesYear').onchange=()=>{selectedSalesMonth=`${$('#salesYear').value}-01`; render();};
$('#txForm select[name=sku]').onchange=()=>{const f=$('#txForm'); f.quantity.dataset.userEdited=''; f.unitPrice.dataset.userEdited=''; prefillUpdateItem();}; $('#txForm input[name=quantity]').oninput=e=>e.target.dataset.userEdited='true'; $('#txForm input[name=unitPrice]').oninput=e=>e.target.dataset.userEdited='true';
$('#txForm').onsubmit=async e=>{e.preventDefault(); await applyTransaction(Object.fromEntries(new FormData(e.target))); e.target.quantity.dataset.userEdited=''; e.target.unitPrice.dataset.userEdited=''; e.target.note.value=''; await render();};
$('#refreshRestock').onclick=render; $('#restockSearch').oninput=render; $('#applyRestock').onclick=async()=>{const restockDate=$('#restockDate')?.value||today(); let rows=0, units=0; for(const tr of $$('#restockRows tr[data-sku]')){const qty=+tr.querySelector('.restockAdded').value||0; if(qty<=0) continue; await applyTransaction({date:restockDate,sku:tr.dataset.sku,type:'restocked',quantity:qty,note:`Restock date ${restockDate}: added ${qty}; shelf quantity ${tr.dataset.current} to ${(+tr.dataset.current||0)+qty}`}); rows++; units+=qty;} alert(`Restock saved for ${restockDate}. ${units} units added across ${rows} item${rows===1?'':'s'}.`); await render();};
$('#buildAudit').onclick=render; $('#auditSearch').oninput=render; $('#markVisibleMatched').onclick=()=>{$$('#auditRows .auditMatch').forEach(chk=>{chk.checked=true; chk.dispatchEvent(new Event('change'));});};
$('#applyAudit').onclick=async()=>{
  const incomplete=[...$$('#auditRows tr[data-sku]')].filter(row=>!row.querySelector('.auditMatch').checked && row.querySelector('.auditActual').value==='');
  if(incomplete.length){
    if(confirm(`${incomplete.length} visible item${incomplete.length===1?'':'s'} are not marked as matching and have no updated quantity.

Choose OK to check all of those items as Matches. Choose Cancel/Go Back to return and review them.`)){
      incomplete.forEach(row=>{const chk=row.querySelector('.auditMatch'); chk.checked=true; chk.dispatchEvent(new Event('change'));});
    } else { return; }
  }
  let changed=0, confirmed=0, skipped=0; const auditRows=[]; const auditDate=$('#auditDate')?.value||today();
  for(const row of $$('#auditRows tr[data-sku]')){
    const sku=row.dataset.sku, match=row.querySelector('.auditMatch'), inp=row.querySelector('.auditActual'), expected=+inp.dataset.expected;
    if(match.checked){confirmed++; auditRows.push({sku,expected,actual:expected,status:'matched'}); continue;}
    if(inp.value===''){skipped++; auditRows.push({sku,expected,status:'unverified',reason:'No count entered'}); continue;}
    const counted=+inp.value, diff=counted-expected;
    if(diff>0){
      const msg=`${sku} was counted higher than the system inventory.\n\nSystem expected: ${expected}\nActual count: ${counted}\nDifference: +${diff}\n\nThis will be recorded as an inventory count correction, not a restock. Use Update > Restock if these units were intentionally added to the shelf.\n\nChoose OK for Re-Count/accept this correction. Choose Cancel/Go Back to stop and review.`;
      if(!confirm(msg)) return;
      await applyTransaction({date:auditDate,sku,type:'inventory_correction',quantity:diff,note:`Inventory audit re-count/found on shelf: adjusted from ${expected} to ${counted}`});
      changed++; auditRows.push({sku,expected,actual:counted,type:'inventory_correction',quantity:diff,status:'adjusted',reason:'Re-count accepted; counted higher than system inventory'});
    }
    if(diff<0){
      const shortageType=row.querySelector('.auditShortage').value;
      if(!shortageType){skipped++; auditRows.push({sku,expected,actual:counted,status:'shortage without type',reason:'Shortage found but lost/removed not selected'}); continue;}
      await applyTransaction({date:auditDate,sku,type:shortageType,quantity:-diff,note:`Inventory audit ${shortageType}: adjusted from ${expected} to ${counted}`});
      changed++; auditRows.push({sku,expected,actual:counted,type:shortageType,quantity:-diff,status:'adjusted',reason:shortageType==='lost'?'Shortage recorded as lost':'Shortage recorded as removed'});
    }
    if(diff===0){confirmed++; auditRows.push({sku,expected,actual:counted,status:'matched'});}
  }
  await put('audits',{date:auditDate,confirmed,adjusted:changed,skipped,rows:auditRows,createdAt:Date.now()});
  alert(`Inventory saved for ${auditDate}. ${confirmed} confirmed, ${changed} adjusted, ${skipped} left unverified.`); await render();
};

async function exportRegisterCsv(){
  const items=await all('items'), txns=await all('transactions'), settings=await getSettings(), finance=await all('finance');
  const start=$('#registerStart')?.value||`${currentYear()}-01-01`, end=$('#registerEnd')?.value||today();
  const rows=financeRegisterRows(items,txns,settings,finance,start,end);
  const headers=['Date','Type','SKU','Item','Quantity','Gross Sales','Commission','Net/Payout','Expense','COGS','Description'];
  const csv=[headers.join(',')].concat(rows.map(r=>[r.date,r.type,r.sku,r.item,r.qty,r.gross.toFixed? r.gross.toFixed(2):r.gross,r.commission.toFixed? r.commission.toFixed(2):r.commission,r.net.toFixed? r.net.toFixed(2):r.net,r.expense.toFixed? r.expense.toFixed(2):r.expense,r.cogs.toFixed? r.cogs.toFixed(2):r.cogs,r.description].map(csvEscape).join(','))).join('\n');
  downloadText(`coop-finance-register-${start}-to-${end}.csv`,csv,'text/csv');
}
async function exportFinancePdf(){
  const items=await all('items'), txns=await all('transactions'), settings=await getSettings(), finance=await all('finance');
  const start=$('#registerStart')?.value||`${currentYear()}-01-01`, end=$('#registerEnd')?.value||today();
  const rows=financeRegisterRows(items,txns,settings,finance,start,end);
  const summary=['annual','quarterly','monthly'].map(p=>{const t=financeTotals(items,txns,settings,finance,p); return `<tr><td>${p}</td><td>${money(t.gross)}</td><td>${money(t.commission)}</td><td>${money(t.net)}</td><td>${money(t.expenses)}</td>${settings.enableCogs?`<td>${money(t.cogs)}</td>`:''}<td>${money(t.profit)}</td></tr>`;}).join('');
  const body=`<h2>Summary</h2><table><thead><tr><th>Period</th><th>Gross</th><th>Commission</th><th>Net</th><th>Expenses</th>${settings.enableCogs?'<th>COGS</th>':''}<th>Profit</th></tr></thead><tbody>${summary}</tbody></table><h2>Register ${start} to ${end}</h2><table class="compactPrint"><thead><tr><th>Date</th><th>Type</th><th>SKU</th><th>Item</th><th>Qty</th><th>Gross</th><th>Comm.</th><th>Net/Payout</th><th>Expense</th>${settings.enableCogs?'<th>COGS</th>':''}<th>Description</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${r.date}</td><td>${r.type}</td><td>${r.sku}</td><td>${r.item}</td><td>${r.qty}</td><td>${money(r.gross)}</td><td>${money(r.commission)}</td><td>${money(r.net)}</td><td>${money(r.expense)}</td>${settings.enableCogs?`<td>${money(r.cogs)}</td>`:''}<td>${r.description}</td></tr>`).join('')||'<tr><td colspan="11">No register rows.</td></tr>'}</tbody></table>`;
  printWindow('Financial Register Report',body,settings);
}
$('#exportCurrentInventoryPdf')?.addEventListener('click',exportCurrentInventoryPdf);
$('#exportAuditHistoryPdf')?.addEventListener('click',exportAuditHistoryPdf);
$('#exportItemsYearlyPdf')?.addEventListener('click',()=>exportYearlySalesPdf('itemsYearlySalesSheet'));
$('#exportPerformanceYearlyPdf')?.addEventListener('click',()=>exportYearlySalesPdf('performanceYearlySalesSheet'));

$('#expenseForm')?.addEventListener('submit',async e=>{e.preventDefault(); const o=Object.fromEntries(new FormData(e.target)); const amount=+o.amount||0; if(!amount) return alert('Enter an amount first.'); await put('finance',{date:o.date||today(),type:o.type||'expense',amount,description:o.description||'',createdAt:Date.now()}); e.target.amount.value=''; e.target.description.value=''; await render();});
$('#exportRegisterCsv')?.addEventListener('click',exportRegisterCsv);
$('#exportFinancePdf')?.addEventListener('click',exportFinancePdf);
$('#registerStart')?.addEventListener('change',async()=>renderFinances(await all('items'),await all('transactions'),await getSettings(),await all('finance')));
$('#registerEnd')?.addEventListener('change',async()=>renderFinances(await all('items'),await all('transactions'),await getSettings(),await all('finance')));
$('#settingsForm').onsubmit=async e=>{e.preventDefault(); const current=await getSettings(); const o=Object.fromEntries(new FormData(e.target)); const logoDataUrl=e.target.logoFile.files[0]?await imageToDataUrl(e.target.logoFile.files[0]):current.logoDataUrl; await put('settings',{...current,id:'main',businessName:o.businessName,storeName:o.storeName,memberNumber:o.memberNumber||'348',commissionRate:(+o.commissionRatePercent||0)/100,semiannualMemberFee:+o.semiannualMemberFee||0,enableCogs:!!o.enableCogs,themeColor:o.themeColor||'teal',fontChoice:o.fontChoice||'system',uiFontSize:+o.uiFontSize||14,pdfFontSize:+o.pdfFontSize||9,logoDataUrl}); await render();};
$('#addMemberFeeBtn').onclick=async()=>{const f=$('#settingsForm'); const amount=+f.semiannualMemberFee.value||0; if(!amount) return alert('Enter a member fee amount first.'); await put('finance',{date:f.memberFeeDate.value||today(),type:'member_fee',amount,description:'Semiannual member fee paid',createdAt:Date.now()}); await render();};
$('#addOtherFeeBtn').onclick=async()=>{const f=$('#settingsForm'); const amount=+f.otherFeeAmount.value||0; if(!amount) return alert('Enter an other fee amount first.'); await put('finance',{date:f.otherFeeDate.value||today(),type:'fee',amount,description:f.otherFeeDescription.value||'Other fee',createdAt:Date.now()}); f.otherFeeAmount.value=''; f.otherFeeDescription.value=''; await render();};
$('#exportBtn').onclick=async()=>{const data={items:await all('items'),transactions:await all('transactions'),settings:await getSettings(),finance:await all('finance'),audits:await all('audits'),appVersion:'v15',exportedAt:new Date().toISOString()}; const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'})); a.download='coop-inventory-backup.json'; a.click();};
$('#importFile').onchange=e=>{const file=e.target.files[0]; if(!file) return; const fr=new FileReader(); fr.onload=async()=>{const d=JSON.parse(fr.result); await clear('items'); await clear('transactions'); await clear('finance'); await clear('audits'); for(const i of d.items||[]) await put('items',i); for(const t of d.transactions||[]) await put('transactions',{...t,date:normalizeMonthEndDate(t.date)}); for(const f of d.finance||[]) await put('finance',{...f,date:normalizeMonthEndDate(f.date)}); for(const a of d.audits||[]) await put('audits',a); await put('settings',{id:'main',themeColor:'teal',fontChoice:'system',...(d.settings||{})}); await render();}; fr.readAsText(file);};
$('#resetBtn').onclick=async()=>{if(confirm('Reset app data to the attached spreadsheet seed data?')){await seed(true); await forceRestoreSeedQuantities(); await render();}};
$('#repairInventoryBtn')?.addEventListener('click',async()=>{if(confirm('Restore current shelf quantities from the spreadsheet seed data? This will not remove items.')){await forceRestoreSeedQuantities(); await render(); alert('Seed inventory quantities restored.');}});
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault(); deferredInstall=e; $('#installBtn').classList.remove('hidden');}); $('#installBtn').onclick=()=>deferredInstall?.prompt();
if('serviceWorker' in navigator) navigator.serviceWorker.register('./service-worker.js');
db=await openDb(); await seed(false); await repairInventoryFromSeed(); await render();

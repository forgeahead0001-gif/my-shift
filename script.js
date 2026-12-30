const SUPABASE_URL="https://zqifjvvmfmeibfufpcln.supabase.co";
const SUPABASE_KEY="sb_publishable_ou-wjxtBZF8o73bVSg65vA_9sSCkiyF";
const supabaseClient=window.supabase.createClient(SUPABASE_URL,SUPABASE_KEY,{
  auth:{
    persistSession:true,
    autoRefreshToken:true,
    detectSessionInUrl:true,
    storage:window.localStorage
  }
});
const KEY="myShiftData_v1";
const CALENDAR_KEY="myShiftCalendarEvents_v1";
const CALENDAR_SYNC_SHORTCUT="マイシフト同期";
const NO_PAID_IDS=["wp_wakashachiya","wp_torisan"];
const CLOUD_ROW={shift_date:"2000-01-01",employer:"__APP_DATA__",start_time:"00:00",end_time:"00:00"};
const WEEKDAYS=["日","月","火","水","木","金","土"];
let currentUser=null,syncTimer=null,syncQueue=Promise.resolve(),loadingUserId=null,lastLoadedUserId=null,syncRevision=0,isApplyingCloud=false,calendarEvents=[];
let authReady=false;
let calendarTouchStart=null;
let authCheckTimer=null;
let authCheckRunning=false;

function setAuthMessage(message,isError=false){const el=document.getElementById("authMessage");el.textContent=message;el.classList.toggle("error",isError)}
function setSyncStatus(message,isError=false){const el=document.getElementById("syncStatus");if(!el)return;el.textContent=message;el.style.color=isError?"#bd7770":"#829387"}

function updatePageScrollLock(){
 const activePage=document.querySelector(".page.active");
 const shouldLock=!!activePage&&(activePage.id==="mine"||activePage.id==="register");
 document.documentElement.classList.toggle("page-locked",shouldLock);
 document.body.classList.toggle("page-locked",shouldLock);
 if(shouldLock)window.scrollTo(0,0);
}

function showLogin(message="",isError=false){
 document.getElementById("appShell").classList.add("hidden");
 document.getElementById("authGate").classList.remove("hidden");
 document.documentElement.classList.remove("page-locked");
 document.body.classList.remove("page-locked");
 setAuthMessage(message,isError);
}

function showApp(user){
 currentUser=user;
 document.getElementById("authGate").classList.add("hidden");
 document.getElementById("appShell").classList.remove("hidden");
 document.getElementById("accountEmail").textContent=user.email||"ログイン中";
 updatePageScrollLock();
}

async function login(event){
 event.preventDefault();
 const email=document.getElementById("loginEmail").value.trim();
 const password=document.getElementById("loginPassword").value;
 const button=document.getElementById("loginButton");
 button.disabled=true;
 button.textContent="ログイン中…";
 setAuthMessage("");
 try{
  const {data:result,error}=await supabaseClient.auth.signInWithPassword({email,password});
  if(error)throw error;
  if(result.user)await handleSignedInUser(result.user);
 }catch(error){
  showLogin(error.message||"ログインできませんでした",true);
 }finally{
  button.disabled=false;
  button.textContent="ログイン";
 }
}

document.getElementById("loginForm").addEventListener("submit",login);
["loginEmail","loginPassword"].forEach(id=>{
 const field=document.getElementById(id);
 field.addEventListener("focus",()=>{
  field.style.webkitUserSelect="text";
  field.style.userSelect="text";
 });
});

async function logout(){
 if(!confirm("ログアウトしますか？"))return;
 try{
  await flushCloudSave();
  const {error}=await supabaseClient.auth.signOut();
  if(error)throw error;
  currentUser=null;
  lastLoadedUserId=null;
  loadingUserId=null;
  showLogin("ログアウトしました");
 }catch(error){
  alert("ログアウト時にエラーが発生しました："+error.message);
 }
}

function localSnapshot(){return JSON.stringify({employers,shifts})}

function normalizePresets(presets){
 return(Array.isArray(presets)?presets:[]).map(p=>{
  if(Array.isArray(p))return[String(p[0]||""),String(p[1]||""),Array.isArray(p[2])?p[2].map(Number).filter(d=>d>=0&&d<=6):[]];
  if(p&&typeof p==="object")return[String(p.start||p[0]||""),String(p.end||p[1]||""),Array.isArray(p.days)?p.days.map(Number).filter(d=>d>=0&&d<=6):[]];
  return null;
 }).filter(p=>p&&p[0]&&p[1]);
}

function restoreCloudData(cloudData){
 if(!cloudData||typeof cloudData!=="object"||!cloudData.employers||!Array.isArray(cloudData.shifts))return false;
 try{localStorage.setItem(KEY+"_before_cloud_"+Date.now(),localSnapshot())}catch(e){}
 isApplyingCloud=true;
 try{
  employers={...cloudData.employers};
  Object.keys(defaults).forEach(k=>{
   if(!employers[k])employers[k]=JSON.parse(JSON.stringify(defaults[k]));
   else employers[k]={...defaults[k],...employers[k],presets:normalizePresets(employers[k].presets||defaults[k].presets)};
  });
  Object.keys(employers).forEach(k=>{employers[k].presets=normalizePresets(employers[k].presets)});
  shifts=cloudData.shifts.filter(s=>s&&s.date&&s.wp);
  data={employers,shifts};
  try{localStorage.setItem(KEY,JSON.stringify(data))}catch(e){}
  renderAll();
 }finally{
  isApplyingCloud=false;
 }
 return true;
}

async function handleSignedInUser(user){
 if(!user||loadingUserId===user.id||lastLoadedUserId===user.id)return;
 loadingUserId=user.id;
 currentUser=user;
 showApp(user);
 setSyncStatus("クラウドデータを読み込み中…");
 try{
  const {data:row,error}=await supabaseClient.from("shifts").select("app_data").eq("user_id",user.id).maybeSingle();
  if(error)throw error;
  if(row&&row.app_data){
   if(!restoreCloudData(row.app_data))throw new Error("クラウドデータの形式を確認できませんでした");
   lastLoadedUserId=user.id;
   setSyncStatus("クラウドから読み込みました");
  }else{
   setSyncStatus("初回データをクラウドに保存中…");
   await saveCloudNow(user.id);
   lastLoadedUserId=user.id;
   setSyncStatus("クラウド同期済み");
  }
  await refreshCalendarEventsFromCloud(false);
 }catch(error){
  lastLoadedUserId=null;
  setSyncStatus("同期エラー："+(error.message||"通信に失敗しました"),true);
 }finally{
  loadingUserId=null;
 }
}

async function saveCloudNow(userId){
 if(!userId||!currentUser||currentUser.id!==userId)return;
 const payload={
  user_id:userId,
  shift_date:CLOUD_ROW.shift_date,
  employer:CLOUD_ROW.employer,
  start_time:CLOUD_ROW.start_time,
  end_time:CLOUD_ROW.end_time,
  app_data:{
   employers:JSON.parse(JSON.stringify(employers)),
   shifts:JSON.parse(JSON.stringify(shifts))
  }
 };
 const {error}=await supabaseClient.from("shifts").upsert(payload,{onConflict:"user_id"});
 if(error)throw error;
}

function scheduleCloudSave(){
 if(!currentUser||isApplyingCloud)return;
 syncRevision++;
 clearTimeout(syncTimer);
 setSyncStatus("変更を保存しました。クラウド同期待機中…");
 syncTimer=setTimeout(()=>{
  const userId=currentUser?.id;
  if(!userId)return;
  const revision=syncRevision;
  syncQueue=syncQueue.then(async()=>{
   if(!currentUser||currentUser.id!==userId)return;
   try{
    await saveCloudNow(userId);
    if(revision===syncRevision)setSyncStatus("クラウド同期済み");
   }catch(error){
    setSyncStatus("クラウド同期失敗："+(error.message||"保存エラー")+"。端末内にはデータが保持されています。",true);
   }
  });
 },600);
}

async function flushCloudSave(){
 clearTimeout(syncTimer);
 if(!currentUser)return;
 const userId=currentUser.id;
 syncQueue=syncQueue.then(()=>saveCloudNow(userId));
 return syncQueue;
}

async function refreshCalendarEventsFromCloud(showStatus=true){
 if(!currentUser)return false;
 try{
  const {data:rows,error}=await supabaseClient.from("calendar_events").select("event_id,event_date,title,start_time,end_time,all_day").eq("user_id",currentUser.id);
  if(error)throw error;
  calendarEvents=(rows||[]).map((item,index)=>{
   const date=String(item.event_date||"").slice(0,10);
   if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return null;
   const allDay=!!item.all_day;
   const start=String(item.start_time||"").slice(0,5);
   const end=String(item.end_time||"").slice(0,5);
   return{id:String(item.event_id||("iphone_"+date+"_"+index)),date,title:String(item.title||"予定"),start:allDay?"終日":start,end:allDay?"":end,allDay};
  }).filter(Boolean);
  saveCalendarEvents();
  renderCalendar();
  if(showStatus)setSyncStatus("iPhoneカレンダーの予定を更新しました");
  return true;
 }catch(error){
  if(showStatus)setSyncStatus("カレンダー予定の取得に失敗しました："+(error.message||"通信エラー"),true);
  return false;
 }
}

async function manualSync(){
 if(!currentUser){alert("ログインしてください");return}
 setSyncStatus("同期の準備中…");
 try{
  await flushCloudSave();
  setSyncStatus("iPhoneカレンダーとの同期を開始します");
  window.location.href="shortcuts://run-shortcut?name="+encodeURIComponent(CALENDAR_SYNC_SHORTCUT);
 }catch(error){
  setSyncStatus("同期を開始できませんでした："+(error.message||"保存エラー"),true);
  alert("同期の準備に失敗しました。\n"+(error.message||"通信環境を確認してください。"));
 }
}

let calendarRefreshTimer=null;

function scheduleCalendarRefresh(){
 if(!currentUser)return;
 clearTimeout(calendarRefreshTimer);
 calendarRefreshTimer=setTimeout(()=>refreshCalendarEventsFromCloud(true),700);
}

window.addEventListener("focus",scheduleCalendarRefresh);
document.addEventListener("visibilitychange",()=>{
 if(!document.hidden)scheduleCalendarRefresh();
});

/* 認証イベントで一時的にセッションが空になった場合、即ログアウト画面にせず再確認する */
async function verifyAuthAfterSignedOut(){
 if(authCheckRunning)return;
 authCheckRunning=true;
 try{
  await new Promise(resolve=>setTimeout(resolve,1200));
  const {data,error}=await supabaseClient.auth.getSession();
  if(error)throw error;
  const user=data.session?.user;
  if(user){
   if(!currentUser||currentUser.id!==user.id){
    lastLoadedUserId=null;
    await handleSignedInUser(user);
   }else{
    showApp(user);
   }
   return;
  }
  currentUser=null;
  lastLoadedUserId=null;
  loadingUserId=null;
  clearTimeout(syncTimer);
  showLogin();
 }catch(error){
  if(currentUser){
   showApp(currentUser);
   setSyncStatus("認証状態を確認できませんでした。通信が回復すると再確認します。",true);
  }else{
   showLogin("認証情報を確認できませんでした。通信環境を確認してください。",true);
  }
 }finally{
  authCheckRunning=false;
 }
}

supabaseClient.auth.onAuthStateChange((event,session)=>{
 if(session?.user){
  clearTimeout(authCheckTimer);
  if(event==="SIGNED_IN"||event==="INITIAL_SESSION"||event==="TOKEN_REFRESHED"||event==="USER_UPDATED"){
   setTimeout(()=>handleSignedInUser(session.user),0);
  }
 }else if(event==="SIGNED_OUT"&&authReady){
  clearTimeout(authCheckTimer);
  authCheckTimer=setTimeout(()=>verifyAuthAfterSignedOut(),0);
 }
});

async function initializeAuth(){
 try{
  const {data:sessionData,error}=await supabaseClient.auth.getSession();
  if(error)throw error;
  authReady=true;
  if(sessionData.session?.user){
   await handleSignedInUser(sessionData.session.user);
  }else if(!currentUser){
   showLogin();
  }
 }catch(error){
  authReady=true;
  if(currentUser){
   showApp(currentUser);
   setSyncStatus("認証状態を確認できませんでした。通信が回復すると再確認します。",true);
  }else{
   showLogin("認証情報を確認できませんでした。通信環境を確認してください。",true);
  }
 }
}

function isPaidEmployer(k){return !NO_PAID_IDS.includes(k)}
function isPaidShift(s){return !!s&&(s.type==="paid"||s.type==="有給"||s.kind==="paid"||s.isPaid===true||(s.hours!==undefined&&s.start==null&&s.end==null))}
function isInstantShift(s){return !!s&&!isPaidShift(s)&&(NO_PAID_IDS.includes(s.wp)||emp(s.wp).instant===true)}
function isValidPaidShift(s){return !isPaidShift(s)||isPaidEmployer(s.wp)}

const defaults={
 wp_sbs:{emoji:"🟣",rate:1450,transport:200,payday:25,closing:31,instant:false,paidHours:5.75,hire:"2026-12-03",resignationDate:"",days:4,presets:[["16:00","21:00"],["16:00","21:45"]]},
 wp_asmo:{emoji:"🩷",rate:1280,transport:0,payday:31,closing:31,instant:false,paidHours:3,hire:"2025-11-25",resignationDate:"",days:3,presets:[["06:00","10:00"],["15:30","18:30"]]},
 wp_hutech:{emoji:"🩵",rate:1280,transport:200,payday:15,closing:31,instant:false,paidHours:3.75,hire:"2026-09-01",resignationDate:"",days:3,presets:[["21:00","00:45"]]},
 wp_griffith:{emoji:"🟢",rate:1350,transport:360,payday:15,closing:31,instant:false,paidHours:5,hire:"",resignationDate:"",days:3,presets:[]},
 wp_wakashachiya:{emoji:"🔴",rate:1300,transport:500,payday:0,closing:31,instant:true,paidHours:4,hire:"",resignationDate:"",days:3,presets:[["11:00","15:00"]]},
 wp_torisan:{emoji:"⚫️",rate:1280,transport:500,payday:0,closing:31,instant:true,paidHours:5,hire:"",resignationDate:"",days:3,presets:[["11:30","16:30"]]}
};

let data;
try{data=JSON.parse(localStorage.getItem(KEY)||"null")}catch(e){data=null}
if(!data)data={employers:{},shifts:[]};
data.employers=data.employers||{};
Object.keys(defaults).forEach(k=>{
 if(!data.employers[k])data.employers[k]=JSON.parse(JSON.stringify(defaults[k]));
 else data.employers[k]={...defaults[k],...data.employers[k],presets:normalizePresets(data.employers[k].presets||defaults[k].presets)};
});
Object.keys(data.employers).forEach(k=>{data.employers[k].presets=normalizePresets(data.employers[k].presets)});
data.shifts=data.shifts||[];
let employers=data.employers,shifts=data.shifts;

try{
 calendarEvents=JSON.parse(localStorage.getItem(CALENDAR_KEY)||"[]");
 if(!Array.isArray(calendarEvents))calendarEvents=[];
}catch(e){calendarEvents=[]}

let viewDate=new Date();
viewDate.setDate(1);
let selectedDate=localDateKey(new Date()),lastDayTapKey=null,lastDayTapTime=0;
const DOUBLE_TAP_INTERVAL=400;
let registerYear=new Date().getFullYear(),registerMonthSet=new Set([new Date().getMonth()+1]),registerDaySet=new Set(),registerEmployer="",registerPreset="";

function localDateKey(d){return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0")}
function save(){
 data.employers=employers;
 data.shifts=shifts;
 try{localStorage.setItem(KEY,JSON.stringify(data))}catch(e){console.error("ローカル保存エラー",e)}
 scheduleCloudSave();
}
function saveCalendarEvents(){try{localStorage.setItem(CALENDAR_KEY,JSON.stringify(calendarEvents))}catch(e){alert("カレンダー予定を保存できませんでした")}}
function emp(k){return employers[k]||{emoji:"⚪",rate:0,transport:0,presets:[]}}
function yen(n){return "¥"+Math.round(n||0).toLocaleString("ja-JP")}
function dateKey(y,m,d){return y+"-"+String(m).padStart(2,"0")+"-"+String(d).padStart(2,"0")}
function parseTime(t){if(typeof t!=="string"||!t.includes(":"))return NaN;let [h,m]=t.split(":").map(Number);return h*60+m}
function shiftStartSort(a,b){
 const timeA=isPaidShift(a)?-1:parseTime(a.start);
 const timeB=isPaidShift(b)?-1:parseTime(b.start);
 const validA=Number.isFinite(timeA)?timeA:Infinity;
 const validB=Number.isFinite(timeB)?timeB:Infinity;
 return validA-validB;
}
function employerDotColor(wp){
 const emoji=String(emp(wp).emoji||"");
 const colors={"🟣":"#9b75d1","🩷":"#e98bb5","🩵":"#72b9d2","🟢":"#70ad83","🔴":"#d97878","⚫️":"#687078","⚫":"#687078","🟡":"#e4bd58","🟠":"#e69a55","🔵":"#6e9bd2","🟤":"#a98265","⚪":"#aab5ad"};
 return colors[emoji]||"#8b9b90";
}
function employerDotHTML(wp){return `<span class="employer-dot" style="color:${employerDotColor(wp)}">●</span>`}

function installCalendarAppearance(){
 if(document.getElementById("calendarAppearanceStyle"))return;
 const style=document.createElement("style");
 style.id="calendarAppearanceStyle";
 style.textContent=`
  html.page-locked,body.page-locked{height:100%;overflow:hidden!important;overscroll-behavior:none}
  body.page-locked{position:fixed;width:100%;left:0;right:0}
  body.page-locked #appShell{height:100dvh;min-height:0;overflow:hidden;display:flex;flex-direction:column}
  body.page-locked .page.active{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch}
  body.page-locked .bottom-nav{flex:0 0 auto;position:relative;z-index:20}
  #mine .summary-grid{display:grid!important;grid-template-columns:repeat(4,minmax(0,1fr))!important;gap:5px!important;width:100%!important}
  #mine .summary-item{min-width:0!important;padding:8px 4px!important;box-sizing:border-box!important;overflow:hidden!important}
  #mine .summary-label{font-size:10px!important;line-height:1.25!important;white-space:normal!important;overflow-wrap:anywhere!important}
  #mine .summary-value{font-size:13px!important;line-height:1.3!important;white-space:normal!important;overflow-wrap:anywhere!important;word-break:break-word!important}
  #register{display:flex;flex-direction:column;justify-content:center}
  .employer-dot{display:inline-block;font-size:14px;line-height:1;vertical-align:middle;flex:0 0 auto}
  .day .dot{display:flex;align-items:center;gap:3px;min-height:13px;padding-left:2px;white-space:nowrap;overflow:hidden}
  .day.payday,.day.instant-day{background:#fff9df!important}
  .day.payday.today,.day.instant-day.today{background:#fff9df!important}
  .day.payday.selected,.day.instant-day.selected{background:#fff2bd!important;border:2px solid #82b696}
  .day .daytop{flex-wrap:wrap!important;row-gap:1px!important}
  .day-pay-amount{display:block!important;flex:0 0 100%!important;width:100%!important;min-width:0!important;box-sizing:border-box!important;overflow:visible!important;text-overflow:clip!important;white-space:nowrap!important;font-size:8px!important;line-height:1.15!important;font-weight:700!important;color:#8b7650!important;text-align:left!important}
  .employer-setting .employer-head .employer-dot{font-size:16px}
  .preset-emoji .employer-dot,.paid-emoji .employer-dot{font-size:15px}
  .salary-payday-details{display:none!important}
  #minePaydayDetails{display:flex!important;flex-direction:row!important;flex-wrap:nowrap!important;align-items:center;gap:5px;white-space:nowrap;overflow-x:auto;max-width:100%;font-size:12px}
  #minePaydayDetails .mine-payday-item{display:inline-flex;align-items:center;gap:3px;flex:0 0 auto;white-space:nowrap}
  #minePaydayDetails .mine-payday-separator{opacity:.55;flex:0 0 auto}
  #summary .summary-grid{display:grid!important;grid-template-columns:repeat(2,minmax(0,1fr))!important;gap:8px!important;width:100%!important}
  #summary .summary-item{display:flex!important;flex-direction:column!important;justify-content:space-between!important;min-width:0!important;min-height:76px!important;height:auto!important;padding:11px 9px!important;overflow:hidden!important;box-sizing:border-box!important}
  #summary .summary-label{display:block!important;margin:0!important;padding:0!important;font-size:11px!important;line-height:1.5!important}
  #summary .summary-value{display:block!important;width:100%!important;margin:6px 0 0!important;padding:0!important;font-size:17px!important;line-height:1.4!important;font-weight:bold!important;white-space:normal!important;overflow-wrap:anywhere!important;word-break:break-word!important}
  @media(max-width:380px){
   #mine .summary-grid{gap:3px!important}
   #mine .summary-item{padding:7px 2px!important}
   #mine .summary-label{font-size:9px!important}
   #mine .summary-value{font-size:11px!important}
   #summary .summary-grid{gap:7px!important}
   #summary .summary-item{min-height:72px!important;padding:10px 8px!important}
   #summary .summary-value{font-size:15px!important}
  }
  #summary #paidSummary{width:100%!important;min-width:0!important;overflow:visible!important}
  #summary #paidSummary .paid-table{width:100%!important;min-width:0!important;table-layout:fixed!important;border-collapse:collapse!important;font-size:10px!important}
  #summary #paidSummary .paid-table th,#summary #paidSummary .paid-table td{box-sizing:border-box!important;padding:3px 2px!important;line-height:1.15!important;text-align:left!important;vertical-align:middle!important;white-space:nowrap!important}
  #summary #paidSummary .paid-table th:nth-child(1),#summary #paidSummary .paid-table td:nth-child(1),#summary #paidSummary .paid-table th:nth-child(2),#summary #paidSummary .paid-table td:nth-child(2),#summary #paidSummary .paid-table th:nth-child(3),#summary #paidSummary .paid-table td:nth-child(3),#summary #paidSummary .paid-table th:nth-child(4),#summary #paidSummary .paid-table td:nth-child(4){width:15%!important}
  #summary #paidSummary .paid-table th:nth-child(5),#summary #paidSummary .paid-table td:nth-child(5){width:40%!important;font-size:9px!important;white-space:nowrap!important}
  #summary #paidSummary .paid-table .paid-next-cell{text-align:left!important;white-space:nowrap!important;font-size:9px!important}
  #settingsList .employer-setting{margin:0 0 2px!important;padding:3px 8px!important}
  #settingsList .employer-setting .employer-head{margin:0!important;padding:0!important;min-height:19px!important;line-height:1.05!important}
  #settingsList .employer-setting .employer-head b{line-height:1!important}
  #settingsList .employer-setting .employer-head button{padding:3px 9px!important;min-height:0!important;line-height:1.1!important;margin:0!important}
  #settingsList .employer-setting .employer-details{margin-top:3px!important;line-height:1.15!important}
  #settingsList .employer-setting .employer-detail{line-height:1.15!important;margin:0!important;padding:0!important}
  #settingsList .employer-setting .preset-setting{margin:2px 0!important;padding:0!important;line-height:1.1!important}
  #settingsList .employer-setting .field{margin:3px 0!important;padding:0!important}
  #settingsList .employer-setting .field label{margin-bottom:2px!important;line-height:1.1!important}
  #settingsList .employer-setting .actions{margin:4px 0 0!important;gap:5px!important}
  .employer-setting .employer-details.hidden{display:none!important}
  .preset-edit-row{padding:5px 0;border-bottom:1px solid #edf2ee}
  .preset-edit-time{display:flex;align-items:center;gap:6px}
  .preset-edit-time input{flex:1;min-width:0}
  .preset-weekdays{display:flex;gap:5px;flex-wrap:wrap;margin-top:5px}
  .preset-weekdays button{min-width:30px;padding:4px 7px;border:1px solid #dce8df;border-radius:7px;background:#fff;color:#718477;font-size:12px;line-height:1.2}
  .preset-weekdays button.on{background:#78a889;border-color:#78a889;color:#fff}
  .preset-days-label{font-size:10px;color:#84958a;margin-top:3px}
  .register-auto-note{font-size:11px;color:#829387;margin:5px 0 8px;line-height:1.4}
  #summary{line-height:1.25!important}
  #summary .panel{padding-top:10px!important;padding-bottom:10px!important}
  #summary .shiftline{margin:2px 0!important;padding:3px 0!important;min-height:0!important;line-height:1.2!important}
  #summary .empty-summary,#summary .note{margin-top:3px!important;margin-bottom:3px!important;line-height:1.25!important}
  #summary p{margin-top:4px!important;margin-bottom:4px!important;line-height:1.25!important}
  #summary table{border-collapse:collapse!important}
  #summary table th,#summary table td{padding-top:3px!important;padding-bottom:3px!important;line-height:1.2!important}
  #summary .salary-accordion-toggle{padding:6px 11px!important;margin:4px 0!important;font-size:14px!important;line-height:1.15!important}
  #summary .salary-accordion-content{line-height:1.2!important}
  .salary-accordion-toggle{width:100%;display:flex;align-items:center;justify-content:center;gap:5px;padding:7px 11px;margin:4px 0;border:1px solid #dce8df;border-radius:10px;background:#f4f8f4;color:#627b69;font-size:14px;font-weight:600;line-height:1.15;cursor:pointer;-webkit-tap-highlight-color:transparent}
  .salary-accordion-toggle:active{background:#eaf2eb}
  .salary-accordion-arrow{display:inline-block;transition:transform .25s ease}
  .salary-accordion-toggle[aria-expanded="true"] .salary-accordion-arrow{transform:rotate(180deg)}
  .salary-accordion-content{overflow:hidden;max-height:0;opacity:0;transition:max-height .35s ease,opacity .25s ease}
  .salary-accordion-content.is-open{max-height:3000px;opacity:1}
  #yearlySalaryGroup{width:100%;box-sizing:border-box;margin:0;padding:0}
  #yearlySalaryGroup .salary-accordion-toggle{margin-top:6px}
  #yearlySalaryAccordionContent{width:100%}
  #yearlySalaryAccordionContent table{width:100%}
  #yearlySalaryBody.is-open tr{animation:salaryRowIn .28s ease both}
  @keyframes salaryRowIn{from{opacity:0;transform:translateY(-5px)}to{opacity:1;transform:translateY(0)}}
 `;
 document.head.appendChild(style);
}

function ensureSalarySummaryCards(){
 const mineGrid=document.querySelector("#mine .summary-grid");
 const salaryGrid=[...document.querySelectorAll("#summary .summary-grid")].find(grid=>grid.querySelector("#salaryHours"));
 if(mineGrid&&salaryGrid&&!salaryGrid.dataset.mineStyleCopied){
  const clone=mineGrid.cloneNode(true);
  const idMap={monthHours:"salaryHours",monthGross:"salaryGross",monthDeposit:"salaryDeposit",monthNet:"salaryNet"};
  Object.entries(idMap).forEach(([oldId,newId])=>{
   const element=clone.querySelector("#"+oldId);
   if(element)element.id=newId;
  });
  salaryGrid.replaceWith(clone);
  clone.dataset.mineStyleCopied="true";
 }
 const summary=document.getElementById("summary");
 if(summary)summary.querySelectorAll("h3").forEach(heading=>{
  const title=heading.textContent.trim();
  if(title==="給与計算"||title==="年間集計"||title==="1〜12月の月別一覧")heading.remove();
 });
}

function toggleSalaryAccordion(id){
 const content=document.getElementById(id);
 const isYearly=id==="yearlySalaryAccordionContent";
 const button=document.getElementById(isYearly?"yearlySalaryToggle":"salaryDetailsToggle");
 if(!content||!button)return;
 const open=!content.classList.contains("is-open");
 content.classList.toggle("is-open",open);
 button.setAttribute("aria-expanded",String(open));
 const arrow=button.querySelector(".salary-accordion-arrow");
 if(arrow)arrow.textContent=open?"🔼":"🔽";
 if(!isYearly){
  const label=button.querySelector("span:last-child");
  if(label)label.textContent=open?"勤務先別の内訳を閉じる":"勤務先別の内訳を表示";
 }
}

function closeSalaryAccordion(id){
 const isYearly=id==="yearlySalaryAccordionContent";
 const content=document.getElementById(id);
 const button=document.getElementById(isYearly?"yearlySalaryToggle":"salaryDetailsToggle");
 if(!content||!button)return;
 content.classList.remove("is-open");
 button.setAttribute("aria-expanded","false");
 const arrow=button.querySelector(".salary-accordion-arrow");
 if(arrow)arrow.textContent="🔽";
 if(!isYearly){
  const label=button.querySelector("span:last-child");
  if(label)label.textContent="勤務先別の内訳を表示";
 }
}

function getJapaneseHolidays(year){
 const holidays=new Map();
 function add(month,day,name){holidays.set(dateKey(year,month,day),name)}
 function nthMonday(month,n){const first=new Date(year,month-1,1).getDay();return 1+((8-first)%7)+(n-1)*7}
 add(1,1,"元日");
 add(2,11,"建国記念の日");
 if(year>=2020)add(2,23,"天皇誕生日");
 add(4,29,"昭和の日");
 add(5,3,"憲法記念日");
 add(5,4,"みどりの日");
 add(5,5,"こどもの日");
 if(year>=2016)add(8,11,"山の日");
 add(11,3,"文化の日");
 add(11,23,"勤労感謝の日");
 if(year>=2000){
  add(1,nthMonday(1,2),"成人の日");
  add(7,nthMonday(7,3),"海の日");
  add(9,nthMonday(9,3),"敬老の日");
  add(10,nthMonday(10,2),"スポーツの日");
 }else{
  add(1,15,"成人の日");
  add(7,20,"海の日");
  add(9,15,"敬老の日");
  add(10,10,"体育の日");
 }
 if(year===2020){
  holidays.delete(dateKey(year,7,nthMonday(7,3)));
  holidays.delete(dateKey(year,10,nthMonday(10,2)));
  holidays.delete(dateKey(year,8,11));
  add(7,23,"海の日");
  add(7,24,"スポーツの日");
  add(8,10,"山の日");
 }
 if(year===2021){
  holidays.delete(dateKey(year,7,nthMonday(7,3)));
  holidays.delete(dateKey(year,10,nthMonday(10,2)));
  holidays.delete(dateKey(year,8,11));
  add(7,22,"海の日");
  add(7,23,"スポーツの日");
  add(8,8,"山の日");
 }
 if(year>=1980&&year<=2099){
  add(3,Math.floor(20.8431+0.242194*(year-1980)-Math.floor((year-1980)/4)),"春分の日");
  add(9,Math.floor(23.2488+0.242194*(year-1980)-Math.floor((year-1980)/4)),"秋分の日");
 }
 if(year===2019){
  add(4,30,"国民の休日");
  add(5,1,"天皇の即位の日");
  add(5,2,"国民の休日");
  add(10,22,"即位礼正殿の儀");
 }
 [...holidays.entries()].forEach(([key])=>{
  const [y,m,d]=key.split("-").map(Number);
  if(new Date(y,m-1,d).getDay()!==0)return;
  let sub=new Date(y,m-1,d+1);
  while(holidays.has(localDateKey(sub)))sub.setDate(sub.getDate()+1);
  holidays.set(localDateKey(sub),"振替休日");
 });
 if(year>=1986){
  for(let month=1;month<=12;month++){
   const last=new Date(year,month,0).getDate();
   for(let day=2;day<last;day++){
    const key=dateKey(year,month,day);
    if(holidays.has(key))continue;
    if(holidays.has(dateKey(year,month,day-1))&&holidays.has(dateKey(year,month,day+1)))holidays.set(key,"国民の休日");
   }
  }
 }
 return holidays;
}

function getJapaneseHolidayName(date){
 const year=Number(String(date).slice(0,4));
 return year?getJapaneseHolidays(year).get(date)||"":"";
}

function adjustedPaydayDate(year,month,payday){
 if(!payday||Number(payday)<=0)return null;
 const lastDay=new Date(year,month,0).getDate();
 let day=Math.min(Number(payday),lastDay);
 let date=dateKey(year,month,day);
 while(true){
  const [y,m,d]=date.split("-").map(Number);
  const weekday=new Date(y,m-1,d).getDay();
  if(weekday!==0&&weekday!==6&&!getJapaneseHolidayName(date))break;
  if(--day<1)return null;
  date=dateKey(y,m,day);
 }
 return date;
}

function getPaydayDateForWorkMonth(year,month,w){
 const payday=Number(w?.payday||0);
 if(!payday)return null;
 const nextMonth=new Date(year,month,1);
 return adjustedPaydayDate(nextMonth.getFullYear(),nextMonth.getMonth()+1,payday);
}

function isJapaneseHolidayEvent(event){
 const holidayName=getJapaneseHolidayName(event.date);
 if(!holidayName)return false;
 const title=String(event.title||"").replace(/\s/g,"").replace(/　/g,"");
 const name=holidayName.replace(/\s/g,"");
 return title===name||title.includes(name)||name.includes(title);
}

function employerSignature(w){
 return JSON.stringify({
  emoji:w.emoji||"",
  rate:Number(w.rate||0),
  transport:Number(w.transport||0),
  payday:Number(w.payday||0),
  closing:Number(w.closing||31),
  instant:!!w.instant,
  paidHours:Number(w.paidHours||0),
  hire:w.hire||"",
  resignationDate:w.resignationDate||"",
  days:Number(w.days||0),
  presets:normalizePresets(w.presets).map(p=>[p[0],p[1],p[2]])
 });
}

function employerGroups(){
 const groups=new Map();
 Object.entries(employers).forEach(([k,w])=>{
  const signature=employerSignature(w);
  if(!groups.has(signature))groups.set(signature,{key:k,ids:[k],w});
  else{
   const g=groups.get(signature);
   g.ids.push(k);
   if(defaults[k]&&!defaults[g.key]){g.key=k;g.w=w}
  }
 });
 return [...groups.values()];
}

function employerGroup(k){return employerGroups().find(g=>g.ids.includes(k))||{key:k,ids:[k],w:emp(k)}}
function groupShifts(group,list=shifts){return list.filter(s=>group.ids.includes(s.wp))}
function paidHours(s){return Number(s.hours||emp(s.wp).paidHours||0)}

function hours(s){
 if(isPaidShift(s))return 0;
 let a=parseTime(s.start),b=parseTime(s.end);
 if(!Number.isFinite(a)||!Number.isFinite(b))return 0;
 if(b<=a)b+=1440;
 return Math.max(0,(b-a-Number(s.breakMin||0))/60);
}

function pay(s){
 const w=emp(s.wp);
 if(isPaidShift(s))return isPaidEmployer(s.wp)?paidHours(s)*Number(w.rate||0):0;
 let start=parseTime(s.start),end=parseTime(s.end);
 if(!Number.isFinite(start)||!Number.isFinite(end))return 0;
 if(end<=start)end+=1440;
 let total=0;
 for(let t=start;t<end;t++){
  const clock=t%1440;
  total+=(clock>=1320||clock<300)?Number(w.rate||0)*1.25:Number(w.rate||0);
 }
 return Math.round(total/60+Number(w.transport||0));
}

function shiftInterval(s){
 if(!s||isPaidShift(s)||!s.date||!s.start||!s.end)return null;
 const [y,m,d]=s.date.split("-").map(Number);
 if(!y||!m||!d)return null;
 const start=parseTime(s.start),endRaw=parseTime(s.end);
 if(!Number.isFinite(start)||!Number.isFinite(endRaw)||start<0||start>=1440||endRaw<0||endRaw>=1440)return null;
 const base=Math.floor(Date.UTC(y,m-1,d)/60000);
 let end=endRaw;
 if(end<=start)end+=1440;
 return{start:base+start,end:base+end};
}

function hasShiftOverlap(candidate,ignoreId=null){
 const target=shiftInterval(candidate);
 if(!target)return false;
 return shifts.some(existing=>{
  if(ignoreId!==null&&String(existing.id)===String(ignoreId)||isPaidShift(existing))return false;
  const current=shiftInterval(existing);
  return current&&target.start<current.end&&current.start<target.end;
 });
}

function addShiftSilent(date,wp,p){
 const s={id:Date.now()+"_"+Math.random().toString(16).slice(2),date,wp,type:"work",start:p[0],end:p[1],breakMin:0};
 if(hasShiftOverlap(s))return false;
 shifts.push(s);
 return true;
}

function addShift(date,wp,preset,type="work"){
 if(!date||!wp)return false;
 if(type==="paid"&&!isPaidEmployer(wp)){alert("この勤務先は有給対象外だよ");return false}
 const s={id:Date.now()+"_"+Math.random().toString(16).slice(2),date,wp,type};
 if(type==="paid")s.hours=Number(emp(wp).paidHours||0);
 else{
  if(!preset||!preset[0]||!preset[1]){alert("勤務時間を選択してね");return false}
  s.start=preset[0];
  s.end=preset[1];
  s.breakMin=0;
  if(hasShiftOverlap(s)){alert("この時間は別のシフトと重複しているため登録できません。");return false}
 }
 shifts.push(s);
 save();
 renderAll();
 openDaySheet();
 return true;
}

function removeShift(id){
 shifts=shifts.filter(s=>String(s.id)!==String(id));
 save();
 renderAll();
 renderDayPanel();
}

function toggleAddShift(){
 const area=document.getElementById("addShiftArea");
 const button=document.getElementById("addShiftButton");
 const open=area.classList.toggle("open");
 button.textContent=open?"− シフト追加を閉じる":"＋ シフトを追加";
}

function openDaySheet(){
 document.getElementById("daySheet").classList.add("open");
 document.getElementById("sheetBackdrop").classList.add("open");
}

function closeDaySheet(){
 document.getElementById("daySheet").classList.remove("open");
 document.getElementById("sheetBackdrop").classList.remove("open");
}

function changeMonth(n){
 viewDate.setMonth(viewDate.getMonth()+n);
 lastDayTapKey=null;
 lastDayTapTime=0;
 renderCalendar();
}

function changeSalaryMonth(n){
 const input=document.getElementById("salaryMonth");
 const current=input.value||dateKey(viewDate.getFullYear(),viewDate.getMonth()+1,1).slice(0,7);
 const [y,m]=current.split("-").map(Number);
 const d=new Date(y,m-1+n,1);
 input.value=dateKey(d.getFullYear(),d.getMonth()+1,1).slice(0,7);
 renderSalary();
}

function changeSalaryYear(n){
 const select=document.getElementById("salaryYear");
 select.value=String(Number(select.value)+n);
 renderYearlySalary();
}

function showPage(id){
 closeDaySheet();
 lastDayTapKey=null;
 lastDayTapTime=0;
 document.querySelectorAll(".page").forEach(x=>x.classList.toggle("active",x.id===id));
 document.querySelectorAll(".bottom-nav button").forEach(x=>x.classList.toggle("active",x.dataset.page===id));
 updatePageScrollLock();
 if(id==="register")renderRegister();
 if(id==="settings")renderSettings();
 if(id==="summary")renderSalary();
}

document.querySelectorAll(".bottom-nav button").forEach(b=>b.onclick=()=>showPage(b.dataset.page));

function normalizeCalendarEvent(item,index){
 if(!item||typeof item!=="object")return null;
 const rawStart=item.startDate||item.start||item.start_time||item.startTime||"";
 const rawEnd=item.endDate||item.end||item.end_time||item.endTime||"";
 const rawDate=item.date||item.eventDate||"";
 let date=rawDate,start="",end="";
 if(rawStart){
  const d=new Date(rawStart);
  if(!Number.isNaN(d.getTime())){
   date=localDateKey(d);
   start=String(d.getHours()).padStart(2,"0")+":"+String(d.getMinutes()).padStart(2,"0");
  }else if(/^\d{4}-\d{2}-\d{2}/.test(String(rawStart))){
   date=String(rawStart).slice(0,10);
   const t=String(rawStart).match(/T(\d{2}):(\d{2})/);
   if(t)start=t[1]+":"+t[2];
  }
 }
 if(rawEnd){
  const d=new Date(rawEnd);
  if(!Number.isNaN(d.getTime()))end=String(d.getHours()).padStart(2,"0")+":"+String(d.getMinutes()).padStart(2,"0");
  else{
   const t=String(rawEnd).match(/T(\d{2}):(\d{2})/);
   if(t)end=t[1]+":"+t[2];
  }
 }
 if(!/^\d{4}-\d{2}-\d{2}$/.test(String(date)))return null;
 const title=String(item.title||item.name||item.summary||"予定").trim()||"予定";
 const allDay=!!(item.isAllDay||item.allDay);
 return{id:String(item.id||("iphone_"+date+"_"+index)),date,title,start:allDay?"終日":start,end:allDay?"":end,allDay};
}

function importCalendarEventsFromURL(){
 const raw=new URLSearchParams(location.search).get("calendarData");
 if(!raw)return false;
 try{
  let parsed=JSON.parse(raw);
  if(parsed&&Array.isArray(parsed.events))parsed=parsed.events;
  if(!Array.isArray(parsed))throw new Error("予定データが配列ではありません");
  calendarEvents=parsed.map(normalizeCalendarEvent).filter(Boolean);
  saveCalendarEvents();
  history.replaceState(null,"",location.pathname+location.hash);
  alert("iPhoneカレンダーの予定を"+calendarEvents.length+"件取り込みました。");
  return true;
 }catch(error){
  alert("カレンダー予定を読み込めませんでした："+error.message);
  return false;
 }
}

function eventsOnDate(date){return calendarEvents.filter(e=>e.date===date&&!isJapaneseHolidayEvent(e))}
function calendarEventTime(e){
 if(e.allDay||e.start==="終日")return"終日";
 if(e.start&&e.end)return e.start+"〜"+e.end;
 if(e.start)return e.start+"〜";
 return"時間未設定";
}

function addCalendarImportControls(){
 const panel=document.querySelector("#settings .panel");
 if(!panel||document.getElementById("calendarImportPanel"))return;
 const box=document.createElement("div");
 box.id="calendarImportPanel";
 box.className="panel";
 box.innerHTML=`<h3>iPhoneカレンダー連携</h3><div class="note">同期ボタンでiPhoneカレンダーとマイシフトの予定を連携します。iPhoneカレンダーの予定は給与計算には含まれません。</div><div class="actions"><button class="primary" type="button" onclick="manualSync()">同期</button></div><div class="note" style="margin-top:9px">同期にはiPhoneのショートカット「${CALENDAR_SYNC_SHORTCUT}」を使用します。</div>`;
 panel.parentNode.insertBefore(box,panel.nextSibling);
}

function paydayEmployersInMonth(year,month){
 const previousMonth=new Date(year,month-2,1);
 const workYear=previousMonth.getFullYear();
 const workMonth=previousMonth.getMonth()+1;
 const workKey=dateKey(workYear,workMonth,1).slice(0,7);
 const workList=shiftsInMonth(workKey);
 const result=[];
 employerGroups().forEach(g=>{
  if(g.w.instant||Number(g.w.payday||0)<=0)return;
  const date=getPaydayDateForWorkMonth(workYear,workMonth,g.w);
  if(!date)return;
  const payoutMonth=date.slice(0,7);
  if(g.w.resignationDate&&payoutMonth>g.w.resignationDate.slice(0,7))return;
  const arr=groupShifts(g,workList).filter(isValidPaidShift);
  if(!arr.length)return;
  const gross=arr.reduce((sum,s)=>sum+pay(s),0);
  const amount=Math.round(gross*(g.ids.includes("wp_sbs")?0.842:1));
  if(amount>0)result.push({date,key:g.key,group:g,amount});
 });
 return result.sort((a,b)=>a.date.localeCompare(b.date));
}

function calendarPayAmount(date){
 const fixedAmount=paydayEmployersInMonth(Number(date.slice(0,4)),Number(date.slice(5,7))).filter(item=>item.date===date).reduce((sum,item)=>sum+item.amount,0);
 const instantAmount=shifts.filter(s=>s.date===date&&isInstantShift(s)&&isValidPaidShift(s)).reduce((sum,s)=>sum+pay(s),0);
 return fixedAmount+instantAmount;
}

function attachCalendarSwipe(){
 const calendar=document.getElementById("calendar");
 if(!calendar)return;
 calendar.ontouchstart=event=>{
  if(event.touches.length!==1){calendarTouchStart=null;return}
  const touch=event.touches[0];
  calendarTouchStart={x:touch.clientX,y:touch.clientY,time:Date.now()};
 };
 calendar.ontouchend=event=>{
  if(!calendarTouchStart||!event.changedTouches.length)return;
  const start=calendarTouchStart;
  calendarTouchStart=null;
  const touch=event.changedTouches[0];
  const dx=touch.clientX-start.x;
  const dy=touch.clientY-start.y;
  if(Math.abs(dy)<45||Math.abs(dy)<Math.abs(dx)*1.2||Date.now()-start.time>900)return;
  if(dy<0)changeMonth(-1);
  else changeMonth(1);
 };
 calendar.ontouchcancel=()=>{calendarTouchStart=null};
}

function renderCalendar(){
 const y=viewDate.getFullYear(),m=viewDate.getMonth()+1;
 document.getElementById("calendarTitle").textContent=y+"年"+m+"月";
 let html=["日","月","火","水","木","金","土"].map((x,i)=>`<div class="dayname" style="grid-column:${i+1};grid-row:1">${x}</div>`).join("");
 const first=new Date(y,m-1,1).getDay();
 const last=new Date(y,m,0).getDate();
 const today=localDateKey(new Date());
 const paydayDates=new Set(paydayEmployersInMonth(y,m).map(x=>x.date));
 for(let slot=0;slot<42;slot++){
  const day=slot-first+1;
  const col=slot%7+1;
  const row=Math.floor(slot/7)+2;
  if(day<1||day>last){
   html+=`<div class="day empty" aria-hidden="true" style="grid-column:${col};grid-row:${row}"></div>`;
   continue;
  }
  const key=dateKey(y,m,day);
  const list=shifts.filter(s=>s.date===key);
  const holidayName=getJapaneseHolidayName(key);
  const hasInstant=list.some(isInstantShift);
  const hasPayday=paydayDates.has(key);
  const amount=calendarPayAmount(key);
  const dayMarker=holidayName?`<span class="day-holiday" style="font-size:8px;line-height:1.2;color:#c77b76;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0;text-align:left">${escapeHTML(holidayName)}</span>`:"";
  const amountMarker=amount>0?`<span class="day-pay-amount">${yen(amount)}</span>`:"";
  const sortedList=[...list].sort(shiftStartSort);
  const dotItems=[...new Set(sortedList.map(s=>s.wp))].map(employerDotHTML).join("");
  const eventDots=eventsOnDate(key).map(()=>'<span style="display:inline-block;width:6px;height:6px;border-radius:50%;background:#aab5ad"></span>').join("");
  html+=`<button type="button" class="day ${selectedDate===key?"selected":""} ${today===key?"today":""} ${hasPayday?"payday":""} ${hasInstant?"instant-day":""}" style="grid-column:${col};grid-row:${row}" onclick="selectDay('${key}')"><div class="daytop" style="display:flex;align-items:center;gap:3px;min-width:0"><span class="daynum">${day}</span>${dayMarker}${amountMarker}</div><div class="dot">${dotItems}${eventDots}</div></button>`;
 }
 document.getElementById("calendar").innerHTML=html;
 attachCalendarSwipe();
 renderDayPanel();
 renderDailySummary();
 renderMonthTotals();
}

function selectDay(key){
 const now=Date.now();
 const isDoubleTap=lastDayTapKey===key&&(now-lastDayTapTime)<=DOUBLE_TAP_INTERVAL;
 selectedDate=key;
 if(isDoubleTap){lastDayTapKey=null;lastDayTapTime=0}
 else{lastDayTapKey=key;lastDayTapTime=now}
 renderCalendar();
 if(isDoubleTap){
  document.getElementById("addShiftArea").classList.add("open");
  document.getElementById("addShiftButton").textContent="− シフト追加を閉じる";
  openDaySheet();
 }else closeDaySheet();
}

function renderDailySummary(){
 const list=shifts.filter(s=>s.date===selectedDate).filter(isValidPaidShift);
 const sortedList=[...list].sort(shiftStartSort);
 const totalHours=list.reduce((sum,s)=>sum+hours(s),0);
 const totalPay=list.reduce((sum,s)=>sum+pay(s),0);
 const events=eventsOnDate(selectedDate);
 const shiftDetails=sortedList.length?sortedList.map(s=>{
  const time=isPaidShift(s)?"有給":s.start+"〜"+s.end;
  return`<div class="daily-breakdown-row"><span>${employerDotHTML(s.wp)}</span><span class="daily-breakdown-info">${time}</span><span class="daily-breakdown-pay">${yen(pay(s))}</span><button type="button" class="daily-breakdown-delete" onclick="removeShift('${s.id}')">削除</button></div>`;
 }).join(""):'<span class="daily-empty">勤務なし</span>';
 const eventDetails=events.map(e=>`<div class="daily-breakdown-row"><span><span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:#aab5ad"></span></span><span class="daily-breakdown-info">${calendarEventTime(e)}　${escapeHTML(e.title)}</span></div>`).join("");
 document.getElementById("dailySummary").innerHTML=`<div class="daily-summary"><div class="daily-total" style="text-align:center"><div class="daily-total-value">${totalHours.toFixed(1)}時間</div><div class="daily-total-value">${yen(totalPay)}</div></div><div class="daily-breakdown">${shiftDetails}${eventDetails}</div></div>`;
}

function escapeHTML(value){
 return String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}

function renderDayPanel(){
 document.getElementById("selectedDate").textContent=selectedDate.replaceAll("-","/");
 const list=shifts.filter(s=>s.date===selectedDate);
 const events=eventsOnDate(selectedDate);
 document.getElementById("dayStatus").innerHTML=(events.length?`<div style="padding:8px 0;border-bottom:1px solid #edf2ee;margin-bottom:8px"><div class="note" style="margin-bottom:5px">iPhoneカレンダー</div>${events.map(e=>`<div class="shiftline"><span><span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:#aab5ad"></span></span><span>${escapeHTML(calendarEventTime(e))}　${escapeHTML(e.title)}</span></div>`).join("")}</div>`:"")+(list.length?"":"<p class='empty-summary'>この日の登録シフトはありません。</p>");
 const presetHtml=employerGroups().map(g=>{
  if(!g.w.presets?.length)return"";
  return g.w.presets.map(p=>`<button class="preset" onclick='addShift("${selectedDate}","${g.key}",${JSON.stringify(p)})'><span class="preset-emoji">${employerDotHTML(g.key)}</span><span class="preset-time">${p[0]}〜${p[1]}</span></button>`).join("");
 }).join("");
 document.getElementById("dayPresets").innerHTML=`<div class="add-caption">勤務時間を選択して登録</div><div class="preset-grid">${presetHtml}</div><div class="paid-area"><div class="paid-title">有給登録</div><div class="paid-grid">${employerGroups().filter(g=>g.ids.some(isPaidEmployer)).map(g=>{const paidWp=g.ids.find(isPaidEmployer);return`<button class="preset paidbtn" onclick="addShift('${selectedDate}','${paidWp}',null,'paid')"><span class="preset-emoji">${employerDotHTML(paidWp)}</span><span>有給</span></button>`}).join("")}</div></div>`;
}

function shiftsInMonth(key){return shifts.filter(s=>s.date&&s.date.startsWith(key))}

function monthNumbers(list){
 const validList=list.filter(isValidPaidShift);
 const workList=list.filter(s=>!isPaidShift(s));
 const gross=validList.reduce((a,s)=>a+pay(s),0);
 const deposit=validList.reduce((a,s)=>a+(!isInstantShift(s)?pay(s):0),0);
 const h=workList.reduce((a,s)=>a+hours(s),0);
 const net=validList.reduce((a,s)=>{
  if(isInstantShift(s))return a;
  return a+pay(s)*(s.wp==="wp_sbs"?0.842:1);
 },0);
 return{h,gross,deposit,net};
}

function ensureMinePaydayDetails(){
 let el=document.getElementById("minePaydayDetails");
 if(el)return el;
 const anchor=document.getElementById("monthNet");
 if(!anchor)return null;
 el=document.createElement("div");
 el.id="minePaydayDetails";
 el.style.cssText="width:100%;margin-top:10px;display:flex;flex-direction:row;flex-wrap:nowrap;align-items:center;gap:5px;white-space:nowrap;overflow-x:auto;max-width:100%;font-size:12px";
 const parent=anchor.parentElement;
 (parent?.parentElement||parent).insertAdjacentElement("afterend",el);
 return el;
}

/* 給料日が同じでも、勤務先ごとに別々の金額を表示 */
function renderMinePaydayDetails(){
 const el=ensureMinePaydayDetails();
 if(!el)return;
 const key=dateKey(viewDate.getFullYear(),viewDate.getMonth()+1,1).slice(0,7);
 const list=shiftsInMonth(key);
 const entries=[];
 employerGroups().forEach(g=>{
  if(g.w.instant||Number(g.w.payday||0)<=0||(g.w.resignationDate&&key>g.w.resignationDate.slice(0,7)))return;
  const arr=groupShifts(g,list).filter(isValidPaidShift);
  if(!arr.length)return;
  const gross=arr.reduce((sum,s)=>sum+pay(s),0);
  if(gross<=0)return;
  const date=getPaydayDateForWorkMonth(viewDate.getFullYear(),viewDate.getMonth()+1,g.w);
  if(!date)return;
  const amount=Math.round(gross*(g.ids.includes("wp_sbs")?0.842:1));
  entries.push({date,key:g.key,amount});
 });
 entries.sort((a,b)=>a.date.localeCompare(b.date)||a.key.localeCompare(b.key));
 el.innerHTML=entries.map((item,index)=>{
  const day=Number(item.date.slice(8,10));
  const separator=index<entries.length-1?'<span class="mine-payday-separator">/</span>':"";
  return`<span class="mine-payday-item">${employerDotHTML(item.key)}<span>${day}日</span><b>${yen(item.amount)}</b></span>${separator}`;
 }).join("");
}

function renderMonthTotals(){
 const key=dateKey(viewDate.getFullYear(),viewDate.getMonth()+1,1).slice(0,7);
 const totals=monthNumbers(shiftsInMonth(key));
 document.getElementById("monthHours").textContent=totals.h.toFixed(1)+"時間";
 document.getElementById("monthGross").textContent=yen(totals.gross);
 document.getElementById("monthDeposit").textContent=yen(totals.deposit);
 document.getElementById("monthNet").textContent=yen(totals.net);
 renderMinePaydayDetails();
}

function changeRegisterYear(n){registerYear+=n;renderRegister()}

function renderRegister(){
 document.getElementById("registerYearTitle").textContent=registerYear+"年";
 document.getElementById("registerMonths").innerHTML=Array.from({length:12},(_,i)=>{
  const m=i+1;
  return`<button class="${registerMonthSet.has(m)?"on":""}" onclick="toggleRegisterMonth(${m})">${m}月</button>`;
 }).join("");
 document.getElementById("registerDays").innerHTML=WEEKDAYS.map((d,i)=>`<button class="${registerDaySet.has(i)?"on":""}" onclick="toggleRegisterDay(${i})">${d}</button>`).join("");
 const groups=employerGroups();
 if(!registerEmployer&&groups.length)registerEmployer=groups[0].key;
 document.getElementById("registerEmployers").innerHTML=groups.map(g=>`<button class="${registerEmployer===g.key?"on":""}" onclick="selectRegisterEmployer('${g.key}')">${employerDotHTML(g.key)}</button>`).join()+`<button class="${registerEmployer==="all"?"on":""}" onclick="selectRegisterEmployer('all')">すべて</button>`;
 const note=document.getElementById("registerAutoNote");
 if(note)note.textContent=registerDaySet.size?"選択した曜日に登録します。曜日をすべて解除すると、勤務先設定の時間ごとの曜日で登録します。":"曜日未選択：勤務先設定で各時間に登録した曜日に自動登録します。";
 renderRegisterPresets();
}

function toggleRegisterMonth(m){registerMonthSet.has(m)?registerMonthSet.delete(m):registerMonthSet.add(m);renderRegister()}
function toggleRegisterDay(d){registerDaySet.has(d)?registerDaySet.delete(d):registerDaySet.add(d);renderRegister()}
function selectRegisterEmployer(k){registerEmployer=k;registerPreset="";renderRegister()}

function renderRegisterPresets(){
 const area=document.getElementById("registerPresetArea");
 const target=document.getElementById("registerPresets");
 if(!registerEmployer){area.classList.add("hidden");return}
 area.classList.remove("hidden");
 let options=[];
 if(registerEmployer==="all")options=[{value:"all",label:"すべての勤務時間"}];
 else{
  options=(emp(registerEmployer).presets||[]).map((p,i)=>({value:String(i),label:p[0]+"〜"+p[1]+(p[2]?.length?"（"+p[2].map(d=>WEEKDAYS[d]).join("・")+"）":"")}));
  options.push({value:"all",label:"すべて"});
 }
 if(!options.length){
  target.innerHTML='<div class="note">この勤務先には勤務時間が登録されていません。</div>';
  return;
 }
 if(!registerPreset)registerPreset=options[0].value;
 if(!options.some(o=>o.value===registerPreset))registerPreset=options[0].value;
 target.innerHTML=options.map(o=>`<button class="${registerPreset===o.value?"on":""}" onclick="selectRegisterPreset('${o.value}')">${o.label}</button>`).join("");
}

function selectRegisterPreset(value){registerPreset=value;renderRegisterPresets()}

function getRegisterDates(daySet=registerDaySet){
 if(!registerMonthSet.size||!daySet.size)return[];
 const dates=[];
 for(const m of registerMonthSet){
  const last=new Date(registerYear,m,0).getDate();
  for(let d=1;d<=last;d++){
   const dt=new Date(registerYear,m-1,d);
   if(daySet.has(dt.getDay()))dates.push(dateKey(registerYear,m,d));
  }
 }
 return dates;
}

function getPresetWeekdays(p){return new Set(Array.isArray(p?.[2])?p[2].map(Number).filter(d=>d>=0&&d<=6):[])}

function bulkAdd(){
 if(!registerMonthSet.size){alert("月を選択してね");return}
 if(!registerEmployer||registerEmployer==="all"&&registerPreset!=="all"){alert("追加する勤務先を選択してね");return}
 let targets=[];
 if(registerEmployer==="all"){
  if(registerPreset!=="all"){alert("勤務先を選択してね");return}
  employerGroups().forEach(g=>g.w.presets.forEach((p,i)=>targets.push({key:g.key,p,index:i})));
 }else{
  const w=emp(registerEmployer);
  if(!w.presets||!w.presets.length){alert("この勤務先には勤務時間が登録されていません");return}
  if(registerPreset==="all")w.presets.forEach((p,i)=>targets.push({key:registerEmployer,p,index:i}));
  else{
   const p=w.presets[Number(registerPreset)];
   if(!p){alert("勤務時間を選択してね");return}
   targets.push({key:registerEmployer,p,index:Number(registerPreset)});
  }
 }
 let count=0,skipped=0,noWeekday=0;
 targets.forEach(({key,p})=>{
  const days=registerDaySet.size?new Set(registerDaySet):getPresetWeekdays(p);
  if(!days.size){noWeekday++;return}
  for(const date of getRegisterDates(days)){
   if(addShiftSilent(date,key,p))count++;
   else skipped++;
  }
 });
 if(!count&&!skipped){
  alert(noWeekday?"曜日が設定されている勤務時間がありません。設定タブで時間ごとに曜日を登録してね。":"登録できるシフトがありませんでした。");
  return;
 }
 save();
 renderAll();
 renderRegister();
 alert(count+"件登録したよ。"+(skipped?"\n"+skipped+"件は既存シフトと時間が重複するためスキップしたよ。":"")+(noWeekday?"\n"+noWeekday+"個の時間帯は曜日未設定のため登録しなかったよ。":""));
}

function bulkDelete(){
 if(!registerMonthSet.size){alert("月を選択してね");return}
 if(!registerEmployer){alert("勤務先を選択してね");return}
 let dates=new Set();
 let targetIds=registerEmployer==="all"?null:employerGroup(registerEmployer).ids;
 if(registerDaySet.size)dates=new Set(getRegisterDates(registerDaySet));
 else if(registerEmployer==="all"){
  employerGroups().forEach(g=>g.w.presets.forEach(p=>getRegisterDates(getPresetWeekdays(p)).forEach(d=>dates.add(d))));
 }else{
  const w=emp(registerEmployer);
  const presets=registerPreset==="all"?w.presets:[w.presets[Number(registerPreset)]].filter(Boolean);
  presets.forEach(p=>getRegisterDates(getPresetWeekdays(p)).forEach(d=>dates.add(d)));
 }
 if(!dates.size){alert("曜日が選択されておらず、勤務時間にも曜日が設定されていません。");return}
 const before=shifts.length;
 shifts=shifts.filter(s=>{
  if(!dates.has(s.date))return true;
  if(targetIds&&!targetIds.includes(s.wp))return true;
  if(registerEmployer!=="all"&&registerPreset&&registerPreset!=="all"){
   if(isPaidShift(s))return true;
   const p=emp(s.wp).presets?.[Number(registerPreset)];
   if(!p||s.start!==p[0]||s.end!==p[1])return true;
  }
  return false;
 });
 const deleted=before-shifts.length;
 if(!deleted){alert("条件に一致するシフトはありませんでした。");return}
 save();
 renderAll();
 renderRegister();
 alert(deleted+"件のシフトを削除したよ。");
}

function renderSalary(){
 ensureSalarySummaryCards();
 const month=document.getElementById("salaryMonth").value||dateKey(viewDate.getFullYear(),viewDate.getMonth()+1,1).slice(0,7);
 document.getElementById("salaryMonth").value=month;
 const [salaryYearNum,salaryMonthNum]=month.split("-").map(Number);
 document.getElementById("salaryMonthTitle").textContent=salaryYearNum+"年"+salaryMonthNum+"月";
 const list=shiftsInMonth(month);
 const totals=monthNumbers(list);
 document.getElementById("salaryHours").textContent=totals.h.toFixed(1)+"時間";
 document.getElementById("salaryGross").textContent=yen(totals.gross);
 document.getElementById("salaryDeposit").textContent=yen(totals.deposit);
 document.getElementById("salaryNet").textContent=yen(totals.net);
 const oldDetails=document.getElementById("salaryPaydayDetails");
 if(oldDetails)oldDetails.remove();
 document.getElementById("salaryDetails").innerHTML=employerGroups().map(g=>{
  const arr=groupShifts(g,list).filter(isValidPaidShift);
  if(!arr.length)return"";
  const workArr=arr.filter(s=>!isPaidShift(s));
  const totalHours=workArr.reduce((a,s)=>a+hours(s),0);
  const totalPay=arr.reduce((a,s)=>a+pay(s),0);
  return`<div class="shiftline"><span>${employerDotHTML(g.key)}</span><span>${arr.length}回　${totalHours.toFixed(1)}h</span><b>${yen(totalPay)}</b></div>`;
 }).join("")||"<p class='empty-summary'>この月の勤務データはありません。</p>";
 renderPaidSummary();
 renderYearlySalary();
 ensureSalaryAccordion();
}

function renderSalaryEmployerMonthly(list){
 document.getElementById("salaryEmployerMonthly").innerHTML=employerGroups().map(g=>{
  const arr=groupShifts(g,list).filter(isValidPaidShift);
  if(!arr.length)return"";
  const workArr=arr.filter(s=>!isPaidShift(s));
  const totalHours=workArr.reduce((a,s)=>a+hours(s),0);
  const totalPay=arr.reduce((a,s)=>a+pay(s),0);
  return`<div class="shiftline"><span>${employerDotHTML(g.key)}</span><span>${arr.length}回　${totalHours.toFixed(1)}h</span><b>${yen(totalPay)}</b></div>`;
 }).join("")||"<p class='empty-summary'>この月の勤務データはありません。</p>";
}

function renderYearlySalary(){
 const year=Number(document.getElementById("salaryYear").value);
 if(!year)return;
 document.getElementById("salaryYearTitle").textContent=year+"年";
 const body=document.getElementById("yearlySalaryBody");
 const table=body.closest("table");
 table.querySelector("thead").innerHTML=`<tr><th>月</th><th>実働時間</th><th>勤務</th><th>有給</th><th>給与</th></tr>`;
 let rows="",totalHours=0,totalDays=0,totalPaid=0,totalGross=0;
 for(let m=1;m<=12;m++){
  const list=shiftsInMonth(dateKey(year,m,1).slice(0,7));
  const work=list.filter(s=>!isPaidShift(s));
  const paid=list.filter(s=>isPaidShift(s)&&isPaidEmployer(s.wp));
  const validList=list.filter(isValidPaidShift);
  const h=work.reduce((a,s)=>a+hours(s),0);
  const days=new Set(work.map(s=>s.date)).size;
  const paidCount=paid.length;
  const gross=validList.reduce((a,s)=>a+pay(s),0);
  totalHours+=h;
  totalDays+=days;
  totalPaid+=paidCount;
  totalGross+=gross;
  rows+=`<tr><td>${m}月</td><td>${h.toFixed(1)}h</td><td>${days}日</td><td>${paidCount}日</td><td>${yen(gross)}</td></tr>`;
 }
 document.getElementById("yearHours").textContent=totalHours.toFixed(1)+"時間";
 document.getElementById("yearGross").textContent=yen(totalGross);
 body.innerHTML=rows;
 document.getElementById("yearlySalaryFoot").innerHTML=`<tr><td>合計</td><td>${totalHours.toFixed(1)}h</td><td>${totalDays}日</td><td>${totalPaid}日</td><td>${yen(totalGross)}</td></tr>`;
 ensureSalaryAccordion();
}

document.getElementById("salaryYear").onchange=renderYearlySalary;

function paidGrantSchedule(days){
 const schedule={1:[1,2,2,2,3,3],2:[3,4,4,5,5,6],3:[5,6,6,8,9,10],4:[7,8,9,10,12,13],5:[10,11,12,14,16,18]};
 return schedule[Math.min(5,Math.max(1,Number(days)||1))];
}

function paidGrantDates(hire){
 const first=new Date(hire+"T00:00:00");
 const dates=[new Date(first)];
 dates[0].setMonth(dates[0].getMonth()+6);
 for(let i=1;i<6;i++){
  const d=new Date(dates[i-1]);
  d.setFullYear(d.getFullYear()+1);
  dates.push(d);
 }
 return dates;
}

function paidEntitlementInfo(w){
 if(!w.hire||!w.days)return{granted:0,next:0,nextDate:null};
 const now=new Date();
 now.setHours(23,59,59,999);
 const schedule=paidGrantSchedule(w.days);
 const dates=paidGrantDates(w.hire);
 let granted=0,next=0,nextDate=null;
 for(let i=0;i<dates.length;i++){
  if(dates[i]<=now)granted+=schedule[i];
  else{
   next=schedule[i];
   nextDate=dates[i];
   break;
  }
 }
 return{granted,next,nextDate};
}

function paidEntitlement(w){return paidEntitlementInfo(w).granted}
function isPastResignation(w){if(!w||!w.resignationDate)return false;return localDateKey(new Date())>w.resignationDate}

function renderPaidSummary(){
 const groups=employerGroups().filter(g=>g.ids.some(isPaidEmployer)&&!isPastResignation(g.w));
 const rows=groups.map(g=>{
  const eligibleIds=g.ids.filter(isPaidEmployer);
  const used=shifts.filter(s=>eligibleIds.includes(s.wp)&&isPaidShift(s)).length;
  const info=paidEntitlementInfo(g.w);
  const remaining=Math.max(0,info.granted-used);
  const resignationBeforeNext=!!(g.w.resignationDate&&info.nextDate&&g.w.resignationDate<localDateKey(info.nextDate));
  const nextLabel=resignationBeforeNext?"0日　退職予定":info.nextDate?`${info.next}日　${info.nextDate.getFullYear()}/${info.nextDate.getMonth()+1}/${info.nextDate.getDate()}付与予定`:"—";
  return`<tr><td><span class="paid-emoji">${employerDotHTML(g.key)}</span></td><td>${info.granted}日</td><td>${used}日</td><td>${remaining}日</td><td class="paid-next-cell">${nextLabel}</td></tr>`;
 }).join("");
 document.getElementById("paidSummary").innerHTML=rows?`<table class="paid-table"><colgroup><col style="width:15%"><col style="width:15%"><col style="width:15%"><col style="width:15%"><col style="width:40%"></colgroup><thead><tr><th>勤務先</th><th>現在</th><th>使用</th><th>残り</th><th>次回</th></tr></thead><tbody>${rows}</tbody></table>`:"<p class='note'>有給対象の勤務先なし</p>";
}

function renderSettings(){
 document.getElementById("settingsList").innerHTML=employerGroups().map(g=>{
  const k=g.key,w=g.w;
  return`<div class="employer-setting">
   <div class="employer-head"><b>${employerDotHTML(k)}</b><button class="secondary" id="editButton_${k}" onclick="toggleEdit('${k}')">編集</button></div>
   <div id="details_${k}" class="employer-details hidden">
    <div class="employer-detail">時給 ${yen(w.rate)} / 交通費 ${yen(w.transport)} / 締め ${w.closing||31}日 / 給料日 ${w.payday===0?"即払い":(w.payday===31?"末日":w.payday+"日")}<br>入社日 ${w.hire||"未設定"} / 週${w.days||0}日勤務 / 有給付与 ${paidEntitlement(w)}日<br>退職日 ${w.resignationDate||"未設定"}</div>
    <div class="preset-setting">${(w.presets||[]).map(p=>`<span class="preset-chip">${p[0]}〜${p[1]}</span>`).join("")||'<span class="note">勤務時間未登録</span>'}</div>
    <div id="edit_${k}">
     <div class="field"><label>時給</label><input id="rate_${k}" type="number" value="${w.rate}"></div>
     <div class="field"><label>交通費</label><input id="transport_${k}" type="number" value="${w.transport}"></div>
     <div class="field"><label>締め日</label><input id="closing_${k}" type="number" value="${w.closing||31}"></div>
     <div class="field"><label>給料日（即払い0）</label><input id="payday_${k}" type="number" value="${w.payday}"></div>
     <div class="field"><label>入社日</label><input id="hire_${k}" type="date" value="${w.hire||""}"></div>
     <div class="field"><label>退職日</label><input id="resignationDate_${k}" type="date" value="${w.resignationDate||""}"></div>
     <div class="field"><label>週の所定勤務日数</label><input id="days_${k}" type="number" min="1" max="5" value="${w.days||3}"></div>
     <div class="field"><label>有給1日あたりの時間</label><input id="paidHours_${k}" type="number" step="0.25" value="${w.paidHours||0}"></div>
     <div class="field"><label>即払い</label><input id="instant_${k}" type="checkbox" ${w.instant?"checked":""}></div>
     <div class="note">勤務時間の登録・編集</div>
     <div class="note" style="font-size:11px;margin:3px 0 6px">時間ごとに勤務する曜日を選択してね。</div>
     <div id="presetEdit_${k}">${(w.presets||[]).map((p,i)=>`<div class="field preset-edit-row" data-preset-index="${i}">
      <div class="preset-edit-time"><input id="ps_${k}_${i}" value="${p[0]}〜${p[1]}" aria-label="勤務時間 ${i+1}"><button class="del" onclick="removePreset('${k}',${i})">削除</button></div>
      <div class="preset-days-label">勤務する曜日</div>
      <div class="preset-weekdays">${WEEKDAYS.map((d,day)=>`<button type="button" class="${(p[2]||[]).includes(day)?"on":""}" data-day="${day}" onclick="togglePresetDayUI(this)">${d}</button>`).join("")}</div>
     </div>`).join("")}</div>
     <div class="actions"><button class="secondary" onclick="addPreset('${k}')">＋ 時間を追加</button><button class="primary" onclick="saveEmployer('${k}')">この勤務先を保存</button></div>
    </div>
   </div>
  </div>`;
 }).join("");
 addCalendarImportControls();
}

function toggleEdit(k){
 const details=document.getElementById("details_"+k);
 const button=document.getElementById("editButton_"+k);
 if(!details||!button)return;
 const open=details.classList.toggle("hidden")===false;
 button.textContent=open?"閉じる":"編集";
}

function updateGroupEmployers(k,callback){employerGroup(k).ids.forEach(id=>callback(employers[id]))}
function togglePresetDayUI(button){button.classList.toggle("on")}

function removePreset(k,i){
 updateGroupEmployers(k,w=>w.presets.splice(i,1));
 save();
 renderSettings();
 document.getElementById("details_"+k)?.classList.remove("hidden");
 const button=document.getElementById("editButton_"+k);
 if(button)button.textContent="閉じる";
}

function addPreset(k){
 const t=prompt("勤務時間を入力（例 16:00〜21:45）");
 if(!t)return;
 const p=t.split(/[〜~\-]/).map(x=>x.trim());
 if(p.length!==2||!p.every(x=>/^\d{1,2}:\d{2}$/.test(x))){
  alert("16:00〜21:45 の形式で入力してね");
  return;
 }
 updateGroupEmployers(k,w=>w.presets.push([...p,[]]));
 save();
 renderSettings();
 document.getElementById("details_"+k)?.classList.remove("hidden");
 const button=document.getElementById("editButton_"+k);
 if(button)button.textContent="閉じる";
}

function saveEmployer(k){
 const g=employerGroup(k);
 const values={
  rate:Number(document.getElementById("rate_"+k).value),
  transport:Number(document.getElementById("transport_"+k).value),
  closing:Number(document.getElementById("closing_"+k).value),
  payday:Number(document.getElementById("payday_"+k).value),
  hire:document.getElementById("hire_"+k).value,
  resignationDate:document.getElementById("resignationDate_"+k).value,
  days:Number(document.getElementById("days_"+k).value),
  paidHours:Number(document.getElementById("paidHours_"+k).value),
  instant:document.getElementById("instant_"+k).checked
 };
 const presetRows=[...document.querySelectorAll(`#presetEdit_${k} .preset-edit-row`)];
 const presets=[];
 presetRows.forEach(row=>{
  const index=Number(row.dataset.presetIndex);
  const input=document.getElementById(`ps_${k}_${index}`);
  if(!input)return;
  const parts=input.value.split(/[〜~\-]/).map(x=>x.trim());
  if(parts.length!==2||!parts.every(x=>/^\d{1,2}:\d{2}$/.test(x))){
   alert("勤務時間は16:00〜21:45の形式で入力してね");
   throw new Error("invalid-preset-time");
  }
  const days=[...row.querySelectorAll(".preset-weekdays button.on")].map(button=>Number(button.dataset.day));
  presets.push([parts[0],parts[1],days]);
 });
 values.presets=presets;
 g.ids.forEach(id=>Object.assign(employers[id],JSON.parse(JSON.stringify(values))));
 save();
 renderAll();
 alert("保存したよ");
}

function toggleNewEmployer(){document.getElementById("newEmployer").classList.toggle("hidden")}

function createEmployer(){
 const id="wp_custom_"+Date.now();
 const emoji=document.getElementById("newEmoji").value||"⚪";
 employers[id]={
  emoji,
  rate:Number(document.getElementById("newRate").value),
  transport:Number(document.getElementById("newTransport").value),
  closing:Number(document.getElementById("newClosing").value),
  payday:Number(document.getElementById("newPayday").value),
  hire:document.getElementById("newHire").value,
  resignationDate:"",
  days:Number(document.getElementById("newDays").value),
  instant:document.getElementById("newInstant").checked,
  paidHours:Number(document.getElementById("newPaidHours").value||0),
  presets:[]
 };
 save();
 document.getElementById("newEmployer").classList.add("hidden");
 renderAll();
}

function exportData(){
 const blob=new Blob([JSON.stringify({employers,shifts},null,2)],{type:"application/json"});
 const a=document.createElement("a");
 a.href=URL.createObjectURL(blob);
 a.download="my-shift-backup.json";
 a.click();
 URL.revokeObjectURL(a.href);
}

function importData(e){
 const f=e.target.files[0];
 if(!f)return;
 const r=new FileReader();
 r.onload=()=>{
  try{
   const x=JSON.parse(r.result);
   if(!x.employers||!x.shifts)throw 0;
   employers={...employers,...x.employers};
   Object.keys(employers).forEach(k=>{employers[k].presets=normalizePresets(employers[k].presets)});
   shifts=x.shifts;
   save();
   renderAll();
   alert("読み込み完了");
  }catch(err){
   alert("読み込みできませんでした");
  }
 };
 r.readAsText(f);
}

function renderAll(){
 installCalendarAppearance();
 ensureSalarySummaryCards();
 renderCalendar();
 renderMonthTotals();
 renderRegister();
 renderSalary();
 renderSettings();
}

importCalendarEventsFromURL();
document.getElementById("salaryMonth").value=dateKey(viewDate.getFullYear(),viewDate.getMonth()+1,1).slice(0,7);
document.getElementById("salaryYear").innerHTML=Array.from({length:7},(_,i)=>new Date().getFullYear()-3+i).map(y=>`<option value="${y}">${y}年</option>`).join("");
document.getElementById("salaryYear").value=viewDate.getFullYear();
renderAll();
initializeAuth();

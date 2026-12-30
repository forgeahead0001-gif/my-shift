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
function setAuthMessage(message,isError=false){const el=document.getElementById("authMessage");el.textContent=message;el.classList.toggle("error",isError)}
function setSyncStatus(message,isError=false){const el=document.getElementById("syncStatus");if(!el)return;el.textContent=message;el.style.color=isError?"#bd7770":"#829387"}
function updatePageScrollLock(){const activePage=document.querySelector(".page.active"),shouldLock=!!activePage&&(activePage.id==="mine"||activePage.id==="register");document.documentElement.classList.toggle("page-locked",shouldLock);document.body.classList.toggle("page-locked",shouldLock);if(shouldLock)window.scrollTo(0,0)}
function showLogin(message="",isError=false){document.getElementById("authLoading")?.classList.add("hidden");document.getElementById("appShell").classList.add("hidden");document.getElementById("authGate").classList.remove("hidden");document.documentElement.classList.remove("page-locked");document.body.classList.remove("page-locked");setAuthMessage(message,isError)}
function showApp(user){currentUser=user;document.getElementById("authLoading")?.classList.add("hidden");document.getElementById("authGate").classList.add("hidden");document.getElementById("appShell").classList.remove("hidden");document.getElementById("accountEmail").textContent=user.email||"ログイン中";updatePageScrollLock()}
function getAuthStorageDiagnostic(){const key="sb-zqifjvvmfmeibfufpcln-auth-token";let raw;try{raw=localStorage.getItem(key)}catch(error){return "保存領域を読み取れません："+(error.message||"不明なエラー")}if(!raw)return "Supabaseの保存データ：見つかりません";try{const saved=JSON.parse(raw),hasRefresh=!!saved?.refresh_token,expiresAt=Number(saved?.expires_at||0),expiry=expiresAt?new Date(expiresAt*1000).toLocaleString("ja-JP"):"不明",expired=expiresAt?expiresAt*1000<=Date.now():null;return "Supabaseの保存データ："+(hasRefresh?"あり（更新用トークンあり）":"あり（更新用トークンなし）")+"／アクセストークン期限："+expiry+(expired===null?"":"／期限"+(expired?"切れ":"内"))}catch(error){return "Supabaseの保存データ：形式を読み取れません"}}
async function login(event){event.preventDefault();const email=document.getElementById("loginEmail").value.trim(),password=document.getElementById("loginPassword").value,button=document.getElementById("loginButton");button.disabled=true;button.textContent="ログイン中…";setAuthMessage("");try{const {data:result,error}=await supabaseClient.auth.signInWithPassword({email,password});if(error)throw error;if(result.user)await handleSignedInUser(result.user)}catch(error){showLogin(error.message||"ログインできませんでした",true)}finally{button.disabled=false;button.textContent="ログイン"}}
document.getElementById("loginForm").addEventListener("submit",login);
["loginEmail","loginPassword"].forEach(id=>{const field=document.getElementById(id);field.addEventListener("focus",()=>{field.style.webkitUserSelect="text";field.style.userSelect="text"})});
async function logout(){if(!confirm("ログアウトしますか？"))return;try{await flushCloudSave();const {error}=await supabaseClient.auth.signOut();if(error)throw error;currentUser=null;lastLoadedUserId=null;showLogin("ログアウトしました")}catch(error){alert("ログアウト時にエラーが発生しました："+error.message)}}
function localSnapshot(){return JSON.stringify({employers,shifts})}
function normalizePresets(presets){return(Array.isArray(presets)?presets:[]).map(p=>{if(Array.isArray(p))return[String(p[0]||""),String(p[1]||""),Array.isArray(p[2])?p[2].map(Number).filter(d=>d>=0&&d<=6):[]];if(p&&typeof p==="object")return[String(p.start||p[0]||""),String(p.end||p[1]||""),Array.isArray(p.days)?p.days.map(Number).filter(d=>d>=0&&d<=6):[]];return null}).filter(p=>p&&p[0]&&p[1])}
function restoreCloudData(cloudData){if(!cloudData||typeof cloudData!=="object"||!cloudData.employers||!Array.isArray(cloudData.shifts))return false;try{localStorage.setItem(KEY+"_before_cloud_"+Date.now(),localSnapshot())}catch(e){}isApplyingCloud=true;try{employers={...cloudData.employers};Object.keys(defaults).forEach(k=>{if(!employers[k])employers[k]=JSON.parse(JSON.stringify(defaults[k]));else employers[k]={...defaults[k],...employers[k],presets:normalizePresets(employers[k].presets||defaults[k].presets)}});Object.keys(employers).forEach(k=>{employers[k].presets=normalizePresets(employers[k].presets)});shifts=cloudData.shifts.filter(s=>s&&s.date&&s.wp);data={employers,shifts};try{localStorage.setItem(KEY,JSON.stringify(data))}catch(e){}renderAll()}finally{isApplyingCloud=false}return true}
async function handleSignedInUser(user){if(!user||loadingUserId===user.id||lastLoadedUserId===user.id)return;loadingUserId=user.id;currentUser=user;showApp(user);setSyncStatus("クラウドデータを読み込み中…");try{const {data:row,error}=await supabaseClient.from("shifts").select("app_data").eq("user_id",user.id).maybeSingle();if(error)throw error;if(row&&row.app_data){if(!restoreCloudData(row.app_data))throw new Error("クラウドデータの形式を確認できませんでした");lastLoadedUserId=user.id;setSyncStatus("クラウドから読み込みました")}else{setSyncStatus("初回データをクラウドに保存中…");await saveCloudNow(user.id);lastLoadedUserId=user.id;setSyncStatus("クラウド同期済み")}await refreshCalendarEventsFromCloud(false)}catch(error){lastLoadedUserId=null;setSyncStatus("同期エラー："+(error.message||"通信に失敗しました"),true)}finally{loadingUserId=null}}
async function saveCloudNow(userId){if(!userId||!currentUser||currentUser.id!==userId)return;const payload={user_id:userId,shift_date:CLOUD_ROW.shift_date,employer:CLOUD_ROW.employer,start_time:CLOUD_ROW.start_time,end_time:CLOUD_ROW.end_time,app_data:{employers:JSON.parse(JSON.stringify(employers)),shifts:JSON.parse(JSON.stringify(shifts))}};const {error}=await supabaseClient.from("shifts").upsert(payload,{onConflict:"user_id"});if(error)throw error}
function scheduleCloudSave(){if(!currentUser||isApplyingCloud)return;syncRevision++;clearTimeout(syncTimer);setSyncStatus("変更を保存しました。クラウド同期待機中…");syncTimer=setTimeout(()=>{const userId=currentUser?.id;if(!userId)return;const revision=syncRevision;syncQueue=syncQueue.then(async()=>{if(!currentUser||currentUser.id!==userId)return;try{await saveCloudNow(userId);if(revision===syncRevision)setSyncStatus("クラウド同期済み")}catch(error){setSyncStatus("クラウド同期失敗："+(error.message||"保存エラー")+"。端末内にはデータが保持されています。",true)}})},600)}
async function flushCloudSave(){clearTimeout(syncTimer);if(!currentUser)return;const userId=currentUser.id;syncQueue=syncQueue.then(()=>saveCloudNow(userId));return syncQueue}
async function refreshCalendarEventsFromCloud(showStatus=true){if(!currentUser)return false;try{const {data:rows,error}=await supabaseClient.from("calendar_events").select("event_id,event_date,title,start_time,end_time,all_day").eq("user_id",currentUser.id);if(error)throw error;calendarEvents=(rows||[]).map((item,index)=>{const date=String(item.event_date||"").slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return null;const allDay=!!item.all_day,start=String(item.start_time||"").slice(0,5),end=String(item.end_time||"").slice(0,5);return{id:String(item.event_id||("iphone_"+date+"_"+index)),date,title:String(item.title||"予定"),start:allDay?"終日":start,end:allDay?"":end,allDay}}).filter(Boolean);saveCalendarEvents();renderCalendar();return true}catch(error){if(showStatus)setSyncStatus("カレンダー予定の取得に失敗しました："+(error.message||"通信エラー"),true);return false}}
async function manualAccountSync(){if(!currentUser){alert("ログインしてください");return}setSyncStatus("アカウントデータを同期中…");try{await flushCloudSave();setSyncStatus("アカウントデータをクラウドに保存しました")}catch(error){setSyncStatus("アカウント同期に失敗しました："+(error.message||"保存エラー"),true);alert("アカウントデータの同期に失敗しました。\n"+(error.message||"通信環境を確認してください。"))}}
async function manualCalendarSync(){
 if(!currentUser){alert("ログインしてください");return}
 try{
  await flushCloudSave();
  const exportShifts=shifts.filter(s=>s&&!isPaidShift(s)&&/^\d{4}-\d{2}-\d{2}$/.test(String(s.date||""))&&/^\d{2}:\d{2}$/.test(String(s.start||""))&&/^\d{2}:\d{2}$/.test(String(s.end||""))).map(s=>{
   const emoji=String(emp(s.wp).emoji||"");
   const [y,m,d]=s.date.split("-").map(Number);
   const [sh,sm]=s.start.split(":").map(Number);
   const [eh,em]=s.end.split(":").map(Number);
   const endDate=new Date(y,m-1,d+(eh*60+em<=sh*60+sm?1:0));
   const endKey=endDate.getFullYear()+"-"+String(endDate.getMonth()+1).padStart(2,"0")+"-"+String(endDate.getDate()).padStart(2,"0");
   return{id:String(s.id),title:emoji||"シフト",start:s.date+" "+s.start,end:endKey+" "+s.end};
  });
  const shortcutInput=encodeURIComponent(JSON.stringify({shifts:exportShifts}));
  window.location.href="shortcuts://run-shortcut?name="+encodeURIComponent(CALENDAR_SYNC_SHORTCUT)+"&input=text&text="+shortcutInput;
 }catch(error){
  alert("カレンダー同期の準備に失敗しました。\n"+(error.message||"通信環境を確認してください。"));
 }
}
let calendarRefreshTimer=null;
function scheduleCalendarRefresh(){if(!currentUser)return;clearTimeout(calendarRefreshTimer);calendarRefreshTimer=setTimeout(()=>refreshCalendarEventsFromCloud(true),700)}
window.addEventListener("focus",scheduleCalendarRefresh);
document.addEventListener("visibilitychange",()=>{if(!document.hidden)scheduleCalendarRefresh()});
supabaseClient.auth.onAuthStateChange((event,session)=>{
 if(session?.user){
  setTimeout(()=>handleSignedInUser(session.user),0);
 }else if(event==="SIGNED_OUT"&&authReady){
  currentUser=null;
  lastLoadedUserId=null;
  loadingUserId=null;
  clearTimeout(syncTimer);
  showLogin();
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
   showLogin("ログイン状態が見つかりませんでした。\n"+getAuthStorageDiagnostic());
  }
 }catch(error){
  authReady=true;
  if(currentUser){
   showApp(currentUser);
   setSyncStatus("認証状態を確認できませんでした。通信が回復すると再確認します。",true);
  }else{
   showLogin("認証情報を確認できませんでした："+(error.message||"不明なエラー")+"\n"+getAuthStorageDiagnostic(),true);
  }
 }
}

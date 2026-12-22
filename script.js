/* マイシフトの日別欄 */
function renderDailySummary(){
 const list=shifts.filter(s=>s.date===selectedDate).filter(isValidPaidShift);

 // 1日の合計労働時間（有給時間は含めない）
 const totalHours=list.reduce((sum,s)=>sum+hours(s),0);

 const events=eventsOnDate(selectedDate);

 const shiftDetails=list.length?list.map(s=>{
  const time=isPaidShift(s)?"有給":s.start+"〜"+s.end;
  return `<div class="daily-breakdown-row"><span>${emp(s.wp).emoji}</span><span class="daily-breakdown-info">${time}</span><span class="daily-breakdown-pay">${yen(pay(s))}</span><button type="button" class="daily-breakdown-delete" onclick="removeShift('${s.id}')">削除</button></div>`;
 }).join(""):'<span class="daily-empty">勤務なし</span>';

 const eventDetails=events.map(e=>`
  <div class="daily-breakdown-row">
   <span>⚪️</span>
   <span class="daily-breakdown-info">${calendarEventTime(e)}　${escapeHTML(e.title)}</span>
  </div>`).join("");

 document.getElementById("dailySummary").innerHTML=`
  <div class="daily-summary">
   <div class="daily-total"><div class="daily-total-label">労働時間</div><div class="daily-total-value">${totalHours.toFixed(1)}時間</div></div>
   <div class="daily-breakdown">${shiftDetails}${eventDetails}</div>
  </div>`;
}

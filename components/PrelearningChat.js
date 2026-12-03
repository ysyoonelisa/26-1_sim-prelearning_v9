import { useState, useEffect, useRef } from "react";
import Head from "next/head";

// AI 응답의 **굵게** 표시를 실제 굵은 글씨로 바꿔 보여줌 (별표가 그대로 보이지 않도록)
function renderBold(text) {
  if (typeof text !== "string") return text;
  return text.split(/(\*\*[^*\n]+\*\*)/g).map((p, i) =>
    /^\*\*[^*\n]+\*\*$/.test(p) ? <strong key={i}>{p.slice(2, -2)}</strong> : p.replace(/\*\*/g, "")
  );
}


// ─── 상수 ───
const AREAS = [
  { id: 1, name: "질환·병태생리", icon: "🫀" },
  { id: 2, name: "사정·핵심간호술기", icon: "🩺" },
  { id: 3, name: "약물·처방", icon: "💊" },
  { id: 4, name: "환자안전·의사소통", icon: "🗣️" },
];

const TIMER_WARNING = 2700;    // 45분
const TIMER_SOFT_BLOCK = 3000; // 50분
const TIMER_HARD_BLOCK = 3600; // 60분
const MAX_API_MESSAGES = 40;   // 슬라이딩 윈도우 (기존 20 → 40)
const MIN_TURNS_FOR_COMPLETE = 16;
const MIN_SECONDS_FOR_COMPLETE = 1200; // 20분

// ─── 유틸 ───
function parseAreaTag(text) {
  const areaMatch = text.match(/\[AREA:(\d)\]/);
  const completeMatch = text.match(/\[COMPLETE\]/);
  const cleanText = text.replace(/\[AREA:\d\]/g, "").replace(/\[COMPLETE\]/g, "").trim();
  return { area: areaMatch ? parseInt(areaMatch[1]) : null, isComplete: !!completeMatch, cleanText };
}

function formatTime(seconds) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function getTimestamp() { return new Date().toISOString(); }

// ─── 메인 컴포넌트 ───
export default function PrelearningChat({ systemPrompt, scenarioNum, scenarioTitle }) {
  // ── state ──
  const [phase, setPhase] = useState("login");
  const [studentCode, setStudentCode] = useState("");
  const [messages, setMessages] = useState([]);
  const [inputText, setInputText] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [currentArea, setCurrentArea] = useState(1);
  const [areasReached, setAreasReached] = useState(new Set());
  const [isComplete, setIsComplete] = useState(false);
  const [isSoftBlocked, setIsSoftBlocked] = useState(false);
  const [isHardBlocked, setIsHardBlocked] = useState(false);
  const [turnCount, setTurnCount] = useState(0);
  const [totalTokens, setTotalTokens] = useState({ input: 0, output: 0 });
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [sessionStartTime, setSessionStartTime] = useState(null);
  const [error, setError] = useState(null);
  const [areaTurns, setAreaTurns] = useState({ 1: 0, 2: 0, 3: 0, 4: 0 });
  // 관리자
  const [adminPw, setAdminPw] = useState("");
  const [sessions, setSessions] = useState([]);
  const [adminAuth, setAdminAuth] = useState(false);
  const [expandedSession, setExpandedSession] = useState(null);
  const [adminFilter, setAdminFilter] = useState("all");

  const chatEndRef = useRef(null);
  const timerRef = useRef(null);
  const inputRef = useRef(null);

  // ── 타이머 ──
  useEffect(() => {
    if (phase === "chat" && !isComplete && !isHardBlocked) {
      timerRef.current = setInterval(() => {
        setElapsedSeconds(p => {
          const next = p + 1;
          if (next >= TIMER_SOFT_BLOCK && !isSoftBlocked) setIsSoftBlocked(true);
          if (next >= TIMER_HARD_BLOCK) { setIsHardBlocked(true); clearInterval(timerRef.current); }
          return next;
        });
      }, 1000);
    }
    return () => clearInterval(timerRef.current);
  }, [phase, isComplete, isHardBlocked]);

  useEffect(() => { chatEndRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages, isLoading]);
  useEffect(() => { if (!isLoading && phase === "chat") inputRef.current?.focus(); }, [isLoading, phase]);
  useEffect(() => { if (isHardBlocked && phase === "chat") setTimeout(() => setPhase("complete"), 1000); }, [isHardBlocked]);

  // ── API 호출 (재시도 포함 — 429/500/네트워크 에러 대응) ──
  const callAPI = async (conversationMessages, retries = 2) => {
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const response = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ messages: conversationMessages, system: systemPrompt, stream: false }),
        });

        // 429 Rate Limit → 대기 후 재시도
        if (response.status === 429 && attempt < retries) {
          const wait = (attempt + 1) * 3000; // 3초, 6초
          console.warn(`Rate limit, ${wait/1000}초 후 재시도 (${attempt + 1}/${retries})`);
          await new Promise(r => setTimeout(r, wait));
          continue;
        }

        // 500/502/503/504 서버 에러 → 재시도
        if (response.status >= 500 && attempt < retries) {
          const wait = (attempt + 1) * 2000;
          console.warn(`서버 에러 ${response.status}, ${wait/1000}초 후 재시도`);
          await new Promise(r => setTimeout(r, wait));
          continue;
        }

        if (!response.ok) {
          const err = await response.json().catch(() => ({}));
          throw new Error(err?.error || `서버 오류: ${response.status}`);
        }

        const data = await response.json();
        const text = (data.content || []).map(c => c.text || "").join("");
        if (!text.trim()) throw new Error("AI 응답이 비어있습니다. 다시 시도해주세요.");
        return {
          text,
          inputTokens: data.usage?.input_tokens || 0,
          outputTokens: data.usage?.output_tokens || 0,
        };
      } catch (e) {
        if (attempt < retries && (e.name === "TypeError" || e.message.includes("fetch"))) {
          // 네트워크 에러 → 재시도
          const wait = (attempt + 1) * 2000;
          console.warn(`네트워크 에러, ${wait/1000}초 후 재시도: ${e.message}`);
          await new Promise(r => setTimeout(r, wait));
          continue;
        }
        throw e;
      }
    }
    throw new Error("서버 응답 실패. 잠시 후 다시 시도해주세요.");
  };

  // ── 세션 저장 (재시도 + 실패 시 로컬 백업) ──
  const [saveWarning, setSaveWarning] = useState(false);

  const saveSession = async (sessionData, retries = 2) => {
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await fetch("/api/sessions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(sessionData),
        });
        if (res.ok) {
          setSaveWarning(false);
          return; // 성공
        }
        if (attempt < retries) {
          await new Promise(r => setTimeout(r, 1000));
          continue;
        }
      } catch (e) {
        if (attempt < retries) {
          await new Promise(r => setTimeout(r, 1000));
          continue;
        }
      }
    }
    // 3회 실패 → 로컬 스토리지에 백업 + 경고 표시
    console.error("세션 저장 3회 실패 — 로컬 백업");
    try {
      localStorage.setItem(`backup-${sessionData.studentCode}-${sessionData.scenarioNum}`, JSON.stringify(sessionData));
    } catch (e) { /* localStorage 불가 환경 */ }
    setSaveWarning(true);
  };

  // ── 채팅 시작 (이어하기 포함) ──
  const startChat = async () => {
    if (!studentCode.trim()) return;
    setPhase("chat");
    setIsLoading(true);
    setError(null);

    try {
      // 이어하기: 기존 세션 확인
      const checkRes = await fetch(`/api/sessions?password=__check__&studentCode=${encodeURIComponent(studentCode)}&scenarioNum=${scenarioNum}`);
      let existingSession = null;
      if (checkRes.ok) {
        const checkData = await checkRes.json();
        if (checkData.session && checkData.session.messages && checkData.session.messages.length > 0) {
          existingSession = checkData.session;
        }
      }

      // 기존 세션 복원
      if (existingSession) {
        const s = existingSession;
        setSessionStartTime(s.startTime);
        setMessages(s.messages.map(m => ({ ...m, area: m.area || 1 })));
        setTurnCount(s.turnCount || 0);
        setTotalTokens(s.totalTokens || { input: 0, output: 0 });
        const restoredAreas = new Set(s.areasReached || [1]);
        setAreasReached(restoredAreas);
        const lastAiMsg = [...(s.messages || [])].reverse().find(m => m.role === "assistant");
        setCurrentArea(lastAiMsg?.area || Math.max(...(s.areasReached || [1])));
        const startMs = new Date(s.startTime).getTime();
        const lastMs = new Date(s.lastUpdateTime).getTime();
        setElapsedSeconds(Math.floor((lastMs - startMs) / 1000));
        if (s.areaTurns) setAreaTurns(s.areaTurns);
        if (s.isComplete) { setIsComplete(true); setPhase("complete"); }
        setIsLoading(false);
        return;
      }

      // 새 세션 시작
      const startTime = getTimestamp();
      setSessionStartTime(startTime);

      const initMsg = [{ role: "user", content: "[TIME:0:0]안녕하세요! 사전학습 시작할게요." }];
      const userFirstMsg = { role: "user", content: "안녕하세요! 사전학습 시작할게요.", timestamp: startTime, area: 1 };

      const result = await callAPI(initMsg);

      const parsed = parseAreaTag(result.text);
      if (parsed.area) { setCurrentArea(parsed.area); setAreasReached(new Set([parsed.area])); }

      const aiMsg = { role: "assistant", content: parsed.cleanText, timestamp: getTimestamp(), area: parsed.area || 1 };
      const initialMessages = [userFirstMsg, aiMsg];
      setMessages(initialMessages);
      setTotalTokens({ input: result.inputTokens, output: result.outputTokens });
      setAreasReached(new Set([1]));

      await saveSession({
        studentCode, scenarioNum, startTime, lastUpdateTime: getTimestamp(),
        turnCount: 0, areasReached: [1], areaTurns: { 1: 0, 2: 0, 3: 0, 4: 0 }, isComplete: false,
        totalTokens: { input: result.inputTokens, output: result.outputTokens },
        messages: initialMessages.map(m => ({ role: m.role, content: m.content, timestamp: m.timestamp, area: m.area || null })),
      });
    } catch (err) { setError(err.message); } finally { setIsLoading(false); }
  };

  // ── 메시지 전송 ──
  const sendMessage = async () => {
    if (!inputText.trim() || isLoading || isComplete || isSoftBlocked) return;

    const newAreaTurns = { ...areaTurns, [currentArea]: (areaTurns[currentArea] || 0) + 1 };
    setAreaTurns(newAreaTurns);

    const userMsg = { role: "user", content: inputText.trim(), timestamp: getTimestamp(), area: currentArea };
    const newMsgs = [...messages, userMsg];
    const newTurnCount = turnCount + 1;
    setMessages(newMsgs);
    setInputText("");
    setTurnCount(newTurnCount);
    setIsLoading(true);
    setError(null);

    try {
      // 슬라이딩 윈도우
      const recentMsgs = newMsgs.length > MAX_API_MESSAGES ? newMsgs.slice(-MAX_API_MESSAGES) : newMsgs;

      // API용 메시지 구성: AI에 AREA 태그 복원, 마지막 user에 TIME 메타데이터 주입
      const elMin = Math.floor(elapsedSeconds / 60);
      const apiMsgs = recentMsgs.map((m, idx) => {
        if (m.role === "assistant") {
          return { role: "assistant", content: `[AREA:${m.area || currentArea}]${m.content}` };
        }
        if (idx === recentMsgs.length - 1) {
          return { role: "user", content: `[TIME:${elMin}:${newAreaTurns[currentArea]}]${m.content}` };
        }
        return { role: "user", content: m.content };
      });

      const result = await callAPI(apiMsgs);

      const parsed = parseAreaTag(result.text);
      let newArea = currentArea;
      if (parsed.area) { newArea = parsed.area; setCurrentArea(parsed.area); setAreasReached(p => new Set([...p, parsed.area])); }

      // COMPLETE 안전장치
      const allAreasAfter = new Set([...areasReached, ...(parsed.area ? [parsed.area] : [])]);
      if (parsed.isComplete) {
        const shouldBlock = allAreasAfter.size < 4 || elapsedSeconds < MIN_SECONDS_FOR_COMPLETE || newTurnCount < MIN_TURNS_FOR_COMPLETE;
        if (shouldBlock) {
          parsed.isComplete = false;
          parsed.cleanText += allAreasAfter.size < 4
            ? "\n\n아, 잠깐! 아직 다루지 않은 영역이 남아있는데, 그것도 같이 공부하자!"
            : "\n\n잠깐, 아직 좀 더 깊이 다뤄볼 부분이 있어! 조금만 더 해보자.";
        }
      }
      if (parsed.isComplete) { setIsComplete(true); setAreasReached(new Set([1,2,3,4])); }

      const aiMsg = { role: "assistant", content: parsed.cleanText, timestamp: getTimestamp(), area: newArea };
      const updatedMsgs = [...newMsgs, aiMsg];
      setMessages(updatedMsgs);
      const newTokens = { input: totalTokens.input + result.inputTokens, output: totalTokens.output + result.outputTokens };
      setTotalTokens(newTokens);

      await saveSession({
        studentCode, scenarioNum, startTime: sessionStartTime, lastUpdateTime: getTimestamp(),
        turnCount: newTurnCount,
        areasReached: [...(parsed.isComplete ? [1,2,3,4] : [...areasReached, ...(parsed.area ? [parsed.area] : [])])],
        areaTurns: newAreaTurns, isComplete: parsed.isComplete, totalTokens: newTokens,
        messages: updatedMsgs.map(m => ({ role: m.role, content: m.content, timestamp: m.timestamp, area: m.area || null })),
      });

      if (parsed.isComplete) { clearInterval(timerRef.current); setTimeout(() => setPhase("complete"), 2000); }
    } catch (err) { setError(err.message); } finally { setIsLoading(false); }
  };

  const handleKeyDown = (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendMessage(); } };

  // ── 관리자 ──
  const loadSessions = async () => {
    try {
      const res = await fetch(`/api/sessions?password=${encodeURIComponent(adminPw)}`);
      if (!res.ok) { alert("비밀번호가 틀렸습니다."); return; }
      setSessions((await res.json()).sessions || []); setAdminAuth(true);
    } catch (e) { alert("서버 연결 오류"); }
  };

  const filteredSessions = adminFilter === "all" ? sessions : sessions.filter(s => String(s.scenarioNum) === adminFilter);

  // ── CSV: 메시지별 (질적 분석용) ──
  const exportCSV = () => {
    const target = filteredSessions;
    if (target.length === 0) return;
    const safe = (v) => '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"';
    const header = ["참여자코드","시나리오","시작시간","종료시간","턴수","도달영역","완료여부","입력토큰","출력토큰","메시지순번","메시지역할","메시지영역","메시지영역명","메시지타임스탬프","메시지내용"];
    const an = { 1: "질환·병태생리", 2: "사정·핵심간호술기", 3: "약물·처방", 4: "환자안전·의사소통" };
    const lines = [header.map(h => safe(h)).join(",")];
    target.forEach(s => {
      (s.messages || []).forEach((m, i) => {
        lines.push([safe(s.studentCode),safe(s.scenarioNum),safe(s.startTime),safe(s.lastUpdateTime),safe(s.turnCount),safe((s.areasReached||[]).join(",")),safe(s.isComplete?"완료":"진행중"),safe(s.totalTokens?.input||0),safe(s.totalTokens?.output||0),safe(i+1),safe(m.role==="user"?"학생":"AI"),safe(m.area||""),safe(an[m.area]||""),safe(m.timestamp||""),safe((m.content||"").replace(/\r?\n/g," "))].join(","));
      });
    });
    const blob = new Blob(["\uFEFF"+lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
    a.download = `prelearning-${adminFilter==="all"?"all":"s"+adminFilter}-data-${new Date().toISOString().split("T")[0]}.csv`; a.click();
  };

  // ── CSV: 요약 (세션별 1행) ──
  const exportSummaryCSV = () => {
    const target = filteredSessions;
    if (target.length === 0) return;
    const safe = (v) => '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"';
    const header = ["참여자코드","시나리오","시작시간","종료시간","소요시간(분)","턴수","도달영역","완료여부","입력토큰","출력토큰","총메시지수","학생메시지수","AI메시지수","영역1턴수","영역2턴수","영역3턴수","영역4턴수"];
    const lines = [header.map(h => safe(h)).join(",")];
    target.forEach(s => {
      const msgs = s.messages || [];
      const dur = s.startTime && s.lastUpdateTime ? Math.round((new Date(s.lastUpdateTime)-new Date(s.startTime))/60000) : "";
      const at = s.areaTurns || {};
      lines.push([safe(s.studentCode),safe(s.scenarioNum),safe(s.startTime),safe(s.lastUpdateTime),safe(dur),safe(s.turnCount),safe((s.areasReached||[]).join(",")),safe(s.isComplete?"완료":"진행중"),safe(s.totalTokens?.input||0),safe(s.totalTokens?.output||0),safe(msgs.length),safe(msgs.filter(m=>m.role==="user").length),safe(msgs.filter(m=>m.role==="assistant").length),safe(at[1]||0),safe(at[2]||0),safe(at[3]||0),safe(at[4]||0)].join(","));
    });
    const blob = new Blob(["\uFEFF"+lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
    a.download = `prelearning-${adminFilter==="all"?"all":"s"+adminFilter}-summary-${new Date().toISOString().split("T")[0]}.csv`; a.click();
  };

  // ── 스타일 ──
  const c = { bg:"#F7F6F3", card:"#FFFFFF", pri:"#1B4965", priL:"#E3EDF5", priM:"#2C6E94", acc:"#C4956A", txt:"#2C2C2C", txM:"#6B6B6B", txL:"#999", bdr:"#E5E2DC", sh:"0 1px 3px rgba(0,0,0,0.06)", shM:"0 4px 12px rgba(0,0,0,0.08)" };
  const inputBlocked = isLoading || isComplete || isSoftBlocked;

  // ═══ LOGIN ═══
  if (phase === "login") {
    return (<>
      <Head><title>사전학습 AI — 시나리오 {scenarioNum}</title><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" /></Head>
      <div style={{minHeight:"100vh",background:c.bg,display:"flex",alignItems:"center",justifyContent:"center",fontFamily:"'Apple SD Gothic Neo','Malgun Gothic',sans-serif",padding:20}}>
        <div style={{width:"100%",maxWidth:440,background:c.card,borderRadius:16,padding:"40px 32px",boxShadow:c.shM,border:`1px solid ${c.bdr}`}}>
          <div style={{textAlign:"center",marginBottom:32}}>
            <div style={{width:56,height:56,borderRadius:14,background:c.priL,display:"flex",alignItems:"center",justifyContent:"center",margin:"0 auto 16px",fontSize:28}}>📚</div>
            <h1 style={{fontSize:22,fontWeight:700,color:c.txt,margin:"0 0 6px"}}>사전학습 AI</h1>
            <p style={{fontSize:14,color:c.txM,margin:"0 0 4px"}}>시나리오 {scenarioNum}: {scenarioTitle}</p>
            <p style={{fontSize:12,color:c.txL,margin:0}}>적응형 프리브리핑 활동</p>
          </div>
          <div style={{marginBottom:24}}>
            <label style={{display:"block",fontSize:13,fontWeight:600,color:c.txt,marginBottom:6}}>참여자 코드</label>
            <input type="text" value={studentCode} onChange={e=>{const v=e.target.value.toUpperCase().replace(/[^A-Z0-9]/g,"");if(v.length<=3)setStudentCode(v)}} placeholder="예: P01"
              style={{width:"100%",padding:"12px 14px",border:`1.5px solid ${c.bdr}`,borderRadius:10,fontSize:15,color:c.txt,background:c.bg,outline:"none",boxSizing:"border-box",letterSpacing:"2px",fontWeight:600}} />
            <p style={{fontSize:12,color:c.txM,margin:"6px 0 0"}}>OT에서 배정받은 코드를 입력하세요</p>
          </div>
          <div style={{background:c.priL,borderRadius:10,padding:"14px 16px",marginBottom:24,border:"1px solid #C8D9E8"}}>
            <p style={{fontSize:13,color:c.pri,margin:0,lineHeight:1.5}}><b>활동 안내</b><br/>AI 학습 파트너가 선배 간호사 역할로 여러분의 학습을 도와줍니다. 4개 영역을 순서대로 학습하며, 궁금한 것을 자유롭게 질문하세요. 활동 시간은 50분입니다.</p>
          </div>
          <button onClick={startChat} disabled={!studentCode.trim()} style={{width:"100%",padding:14,border:"none",borderRadius:10,background:!studentCode.trim()?c.bdr:c.pri,color:!studentCode.trim()?c.txL:"#fff",fontSize:15,fontWeight:700,cursor:!studentCode.trim()?"default":"pointer"}}>사전학습 시작하기</button>
          <div style={{textAlign:"center",marginTop:20}}><button onClick={()=>setPhase("admin")} style={{background:"none",border:"none",color:c.txL,fontSize:12,cursor:"pointer",textDecoration:"underline"}}>관리자</button></div>
        </div>
      </div>
    </>);
  }

  // ═══ ADMIN ═══
  if (phase === "admin") {
    return (<>
      <Head><title>관리자 — 사전학습</title></Head>
      <div style={{minHeight:"100vh",background:c.bg,fontFamily:"'Apple SD Gothic Neo','Malgun Gothic',sans-serif",padding:24}}>
        <div style={{maxWidth:960,margin:"0 auto"}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:24}}>
            <h1 style={{fontSize:20,fontWeight:700,color:c.txt,margin:0}}>📊 관리자 — 사전학습 AI</h1>
            <button onClick={()=>{setPhase("login");setAdminAuth(false);setAdminPw("")}} style={{padding:"8px 16px",background:c.card,color:c.txt,border:`1px solid ${c.bdr}`,borderRadius:8,fontSize:13,cursor:"pointer"}}>돌아가기</button>
          </div>
          {!adminAuth ? (
            <div style={{maxWidth:360,margin:"60px auto",background:c.card,borderRadius:12,padding:"32px 24px",border:`1px solid ${c.bdr}`,boxShadow:c.shM}}>
              <label style={{display:"block",fontSize:13,fontWeight:600,color:c.txt,marginBottom:6}}>관리자 비밀번호</label>
              <input type="password" value={adminPw} onChange={e=>setAdminPw(e.target.value)} onKeyDown={e=>{if(e.key==="Enter")loadSessions()}} placeholder="비밀번호 입력" style={{width:"100%",padding:"12px 14px",border:`1.5px solid ${c.bdr}`,borderRadius:10,fontSize:15,color:c.txt,background:c.bg,outline:"none",boxSizing:"border-box",marginBottom:16}} />
              <button onClick={loadSessions} style={{width:"100%",padding:12,background:c.pri,color:"#fff",border:"none",borderRadius:10,fontSize:14,fontWeight:600,cursor:"pointer"}}>로그인</button>
            </div>
          ) : (<>
            <div style={{display:"flex",gap:8,marginBottom:12,flexWrap:"wrap",alignItems:"center"}}>
              <span style={{fontSize:13,color:c.txM,fontWeight:600}}>시나리오:</span>
              {["all","1","2","3","4"].map(f=>(
                <button key={f} onClick={()=>setAdminFilter(f)} style={{padding:"4px 12px",borderRadius:6,border:`1px solid ${adminFilter===f?c.pri:c.bdr}`,background:adminFilter===f?c.priL:c.card,color:adminFilter===f?c.pri:c.txM,fontSize:12,fontWeight:adminFilter===f?700:400,cursor:"pointer"}}>{f==="all"?"전체":`S${f}`}</button>
              ))}
            </div>
            <div style={{display:"flex",gap:8,marginBottom:16,flexWrap:"wrap"}}>
              <button onClick={exportCSV} style={{padding:"8px 16px",background:c.pri,color:"#fff",border:"none",borderRadius:8,fontSize:13,fontWeight:600,cursor:"pointer"}}>📝 대화 CSV</button>
              <button onClick={exportSummaryCSV} style={{padding:"8px 16px",background:c.priM,color:"#fff",border:"none",borderRadius:8,fontSize:13,fontWeight:600,cursor:"pointer"}}>📊 요약 CSV</button>
              <button onClick={loadSessions} style={{padding:"8px 16px",background:c.card,color:c.txt,border:`1px solid ${c.bdr}`,borderRadius:8,fontSize:13,cursor:"pointer"}}>새로고침</button>
              <span style={{fontSize:13,color:c.txM,alignSelf:"center"}}>{adminFilter==="all"?`전체 ${sessions.length}건`:`S${adminFilter} ${filteredSessions.length}건`}</span>
            </div>
            {filteredSessions.length===0?(<div style={{textAlign:"center",padding:60,color:c.txM}}>저장된 대화가 없습니다.</div>):(
              <div style={{display:"flex",flexDirection:"column",gap:12}}>
                {filteredSessions.map((s,i) => {
                  const msgs=s.messages||[]; const uCnt=msgs.filter(m=>m.role==="user").length; const aCnt=msgs.filter(m=>m.role==="assistant").length;
                  const sk=`${s.studentCode}-${s.scenarioNum}`; const isExp=expandedSession===sk;
                  let dur=""; if(s.startTime&&s.lastUpdateTime) dur=Math.round((new Date(s.lastUpdateTime)-new Date(s.startTime))/60000)+"분";
                  return (<div key={i} style={{background:c.card,borderRadius:12,padding:"16px 20px",border:`1px solid ${c.bdr}`,boxShadow:c.sh}}>
                    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}>
                      <div style={{display:"flex",alignItems:"center",gap:8}}>
                        <span style={{fontWeight:700,fontSize:15,color:c.pri}}>{s.studentCode}</span>
                        <span style={{fontSize:12,color:c.txL,background:c.bg,padding:"2px 8px",borderRadius:4}}>S{s.scenarioNum}</span>
                      </div>
                      <div style={{display:"flex",gap:8,alignItems:"center"}}>
                        <span style={{fontSize:12,fontWeight:600,padding:"3px 10px",borderRadius:20,background:s.isComplete?"#E8F5E9":"#FFF3E0",color:s.isComplete?"#2E7D32":"#E65100"}}>{s.isComplete?"✓ 완료":"진행중"}</span>
                        <button onClick={()=>setExpandedSession(isExp?null:sk)} style={{padding:"3px 10px",border:`1px solid ${c.bdr}`,borderRadius:6,background:c.bg,fontSize:11,cursor:"pointer",color:c.txM}}>{isExp?"접기":"대화 보기"}</button>
                      </div>
                    </div>
                    <div style={{display:"flex",gap:16,fontSize:13,color:c.txM,flexWrap:"wrap"}}>
                      <span>턴: <b style={{color:c.txt}}>{s.turnCount}</b></span>
                      <span>영역: <b style={{color:c.txt}}>{(s.areasReached||[]).join(",")}</b></span>
                      <span>학생: <b style={{color:c.txt}}>{uCnt}회</b></span>
                      <span>AI: <b style={{color:c.txt}}>{aCnt}회</b></span>
                      {dur&&<span>시간: <b style={{color:c.txt}}>{dur}</b></span>}
                    </div>
                    {isExp&&(<div style={{marginTop:12,maxHeight:400,overflowY:"auto",background:c.bg,borderRadius:8,padding:12,border:`1px solid ${c.bdr}`}}>
                      {msgs.map((m,mi)=>(<div key={mi} style={{marginBottom:8,padding:"8px 12px",borderRadius:8,background:m.role==="user"?"#E3EDF5":"#fff",border:`1px solid ${m.role==="user"?"#B0C4DE":c.bdr}`}}>
                        <div style={{fontSize:11,color:c.txL,marginBottom:4}}>{m.role==="user"?"👤 학생":"🤖 AI"} · 영역 {m.area||"?"} · {m.timestamp?new Date(m.timestamp).toLocaleTimeString("ko"):""}</div>
                        <div style={{fontSize:13,color:c.txt,lineHeight:1.5,whiteSpace:"pre-wrap"}}>{m.content}</div>
                      </div>))}
                    </div>)}
                  </div>);
                })}
              </div>
            )}
          </>)}
        </div>
      </div>
    </>);
  }

  // ═══ COMPLETE ═══
  if (phase === "complete") {
    return (<>
      <Head><title>사전학습 완료</title></Head>
      <div style={{minHeight:"100vh",background:c.bg,display:"flex",alignItems:"center",justifyContent:"center",fontFamily:"'Apple SD Gothic Neo','Malgun Gothic',sans-serif",padding:20}}>
        <div style={{width:"100%",maxWidth:440,background:c.card,borderRadius:16,padding:"48px 32px",boxShadow:c.shM,textAlign:"center",border:`1px solid ${c.bdr}`}}>
          <div style={{width:64,height:64,borderRadius:16,background:"#E8F5E9",display:"flex",alignItems:"center",justifyContent:"center",margin:"0 auto 20px",fontSize:32}}>✅</div>
          <h1 style={{fontSize:22,fontWeight:700,color:c.txt,marginBottom:8}}>사전학습 완료!</h1>
          <p style={{fontSize:14,color:c.txM,lineHeight:1.6,marginBottom:24}}>시나리오 {scenarioNum} 사전학습을 마쳤습니다.<br/>대화 내용은 자동 저장되었습니다.</p>
          <div style={{background:c.bg,borderRadius:12,padding:"16px 20px",marginBottom:24,border:`1px solid ${c.bdr}`}}>
            <div style={{display:"flex",justifyContent:"space-around",fontSize:13}}>
              <div><div style={{color:c.txM,marginBottom:4}}>대화 턴</div><div style={{fontWeight:700,fontSize:18,color:c.pri}}>{turnCount}</div></div>
              <div><div style={{color:c.txM,marginBottom:4}}>소요 시간</div><div style={{fontWeight:700,fontSize:18,color:c.pri}}>{formatTime(elapsedSeconds)}</div></div>
              <div><div style={{color:c.txM,marginBottom:4}}>도달 영역</div><div style={{fontWeight:700,fontSize:18,color:c.pri}}>{areasReached.size}/4</div></div>
            </div>
          </div>
          {turnCount<10&&<p style={{fontSize:13,color:"#E65100",marginBottom:12}}>⚠ 대화 턴이 10회 미만입니다.</p>}
          <p style={{fontSize:13,color:c.txM}}>조별 공유 시간이 시작됩니다.</p>
        </div>
      </div>
    </>);
  }

  // ═══ CHAT ═══
  return (<>
    <Head><title>사전학습 AI — S{scenarioNum} {studentCode}</title><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" /></Head>
    <div style={{height:"100vh",display:"flex",flexDirection:"column",background:c.bg,fontFamily:"'Apple SD Gothic Neo','Malgun Gothic',sans-serif"}}>
      {/* Header */}
      <div style={{background:c.card,borderBottom:`1px solid ${c.bdr}`,padding:"12px 20px",boxShadow:c.sh,flexShrink:0}}>
        <div style={{maxWidth:720,margin:"0 auto",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
          <div style={{display:"flex",alignItems:"center",gap:10}}>
            <div style={{width:36,height:36,borderRadius:10,background:c.priL,display:"flex",alignItems:"center",justifyContent:"center",fontSize:18}}>📚</div>
            <div>
              <div style={{fontSize:14,fontWeight:700,color:c.txt}}>사전학습 AI — 시나리오 {scenarioNum}</div>
              <div style={{fontSize:11,color:c.txM}}>{studentCode} · {scenarioTitle}</div>
            </div>
          </div>
          <div style={{display:"flex",alignItems:"center",gap:16,fontSize:12,color:elapsedSeconds>=TIMER_SOFT_BLOCK?"#C62828":elapsedSeconds>=TIMER_WARNING?c.acc:c.txM}}>
            <span style={{fontVariantNumeric:"tabular-nums",fontWeight:elapsedSeconds>=TIMER_WARNING?700:400}}>⏱ {formatTime(elapsedSeconds)}</span>
            <span style={{color:turnCount>=10?"#2E7D32":c.txM,fontWeight:turnCount>=10?600:400}}>턴 {turnCount}{turnCount>=10?" ✓":"/10"}</span>
          </div>
        </div>
      </div>
      {/* Area Progress */}
      <div style={{background:c.card,borderBottom:`1px solid ${c.bdr}`,padding:"10px 20px",flexShrink:0}}>
        <div style={{maxWidth:720,margin:"0 auto",display:"flex",gap:6}}>
          {AREAS.map(area=>{const isAct=currentArea===area.id,isR=areasReached.has(area.id);return(
            <div key={area.id} style={{flex:1,padding:"8px 0",borderRadius:8,textAlign:"center",background:isAct?c.priL:isR?"#EDF2F7":c.bg,border:`1.5px solid ${isAct?c.pri:isR?"#B0C4DE":c.bdr}`}}>
              <div style={{fontSize:14,marginBottom:2}}>{area.icon}</div>
              <div style={{fontSize:10,fontWeight:isAct?700:500,color:isAct?c.pri:isR?c.priM:c.txL}}>{area.name}</div>
            </div>);})}
        </div>
      </div>
      {/* Messages */}
      <div style={{flex:1,overflow:"auto",padding:"16px 20px"}}>
        <div style={{maxWidth:720,margin:"0 auto",display:"flex",flexDirection:"column",gap:12}}>
          {messages.map((msg,i)=>{const isU=msg.role==="user";const prev=messages[i-1];const showBadge=!isU&&msg.area&&(!prev||prev.area!==msg.area);return(
            <div key={i}>
              {showBadge&&(<div style={{textAlign:"center",margin:"8px 0 12px"}}><span style={{fontSize:12,fontWeight:600,color:c.pri,background:c.priL,padding:"4px 14px",borderRadius:20,border:"1px solid #B0C4DE"}}>{AREAS.find(a=>a.id===msg.area)?.icon} 영역 {msg.area}: {AREAS.find(a=>a.id===msg.area)?.name}</span></div>)}
              <div style={{display:"flex",justifyContent:isU?"flex-end":"flex-start",alignItems:"flex-end",gap:8}}>
                {!isU&&<div style={{width:32,height:32,borderRadius:10,background:c.priL,display:"flex",alignItems:"center",justifyContent:"center",fontSize:16,flexShrink:0}}>👩‍⚕️</div>}
                <div style={{maxWidth:"75%",padding:"12px 16px",borderRadius:isU?"16px 16px 4px 16px":"16px 16px 16px 4px",background:isU?c.pri:c.card,color:isU?"#fff":c.txt,fontSize:14,lineHeight:1.65,boxShadow:c.sh,border:isU?"none":`1px solid ${c.bdr}`,whiteSpace:"pre-wrap",wordBreak:"break-word"}}>{isU ? msg.content : renderBold(msg.content)}</div>
              </div>
            </div>);})}
          {isLoading&&(<div style={{display:"flex",gap:8,alignItems:"flex-end"}}>
            <div style={{width:32,height:32,borderRadius:10,background:c.priL,display:"flex",alignItems:"center",justifyContent:"center",fontSize:16}}>👩‍⚕️</div>
            <div style={{padding:"14px 18px",borderRadius:"16px 16px 16px 4px",background:c.card,border:`1px solid ${c.bdr}`,boxShadow:c.sh}}>
              <div style={{display:"flex",gap:4}}>{[0,1,2].map(j=><div key={j} style={{width:7,height:7,borderRadius:"50%",background:c.txL,animation:"bounce 1.2s infinite",animationDelay:`${j*0.15}s`}}/>)}</div>
            </div>
          </div>)}
          {error&&(<div style={{textAlign:"center",padding:"12px 16px",background:"#FFF5F5",border:"1px solid #FFD0D0",borderRadius:10,fontSize:13,color:"#C62828"}}>오류: {error}<br/><button onClick={()=>setError(null)} style={{marginTop:6,padding:"4px 12px",background:"#C62828",color:"#fff",border:"none",borderRadius:6,fontSize:12,cursor:"pointer"}}>닫기</button></div>)}
          {/* 저장 경고 숨김: 다시 보이게 하려면 false&& 를 지우세요 */ false&&saveWarning&&(<div style={{textAlign:"center",padding:"10px 16px",background:"#FFF8E1",border:"1px solid #FFE082",borderRadius:10,fontSize:12,color:"#E65100",marginTop:4}}>⚠ 대화 저장에 일시적 문제가 있습니다. 대화는 계속 가능하며, 자동으로 재시도합니다.</div>)}
          <div ref={chatEndRef}/>
        </div>
      </div>
      {/* Input */}
      <div style={{background:c.card,borderTop:`1px solid ${c.bdr}`,padding:"12px 20px 16px",flexShrink:0}}>
        <div style={{maxWidth:720,margin:"0 auto"}}>
          {isComplete?(<div style={{textAlign:"center",padding:12,color:c.pri,fontSize:14,fontWeight:600}}>✅ 4개 영역 사전학습이 모두 완료되었습니다!</div>)
          :isSoftBlocked?(<div style={{textAlign:"center",padding:12,color:"#C62828",fontSize:14,fontWeight:600}}>⏰ 50분이 경과하여 AI 대화가 종료되었습니다.</div>)
          :elapsedSeconds>=TIMER_WARNING?(<div style={{textAlign:"center",padding:12,color:c.acc,fontSize:14,fontWeight:600}}>⏰ 45분이 경과했습니다. 남은 영역을 마무리해 주세요.</div>):null}
          <div style={{display:"flex",gap:8,alignItems:"flex-end"}}>
            <textarea ref={inputRef} value={inputText} onChange={e=>setInputText(e.target.value)} onKeyDown={handleKeyDown}
              placeholder={isLoading?"AI가 응답 중입니다...":isSoftBlocked?"⏰ 활동 시간이 종료되었습니다":isComplete?"✅ 사전학습이 완료되었습니다":"선배 간호사에게 궁금한 것을 질문하세요..."} disabled={inputBlocked} rows={1}
              style={{flex:1,padding:"12px 14px",border:`1.5px solid ${c.bdr}`,borderRadius:12,fontSize:14,color:c.txt,background:inputBlocked?"#F5F5F5":c.bg,outline:"none",resize:"none",lineHeight:1.5,boxSizing:"border-box",minHeight:44,maxHeight:120}}
              onInput={e=>{e.target.style.height="auto";e.target.style.height=Math.min(e.target.scrollHeight,120)+"px"}}/>
            <button onClick={sendMessage} disabled={!inputText.trim()||inputBlocked}
              style={{width:44,height:44,borderRadius:12,border:"none",background:(!inputText.trim()||inputBlocked)?c.bdr:c.pri,color:"#fff",fontSize:18,cursor:(!inputText.trim()||inputBlocked)?"default":"pointer",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>↑</button>
          </div>
        </div>
      </div>
      <style jsx global>{`@keyframes bounce{0%,60%,100%{transform:translateY(0)}30%{transform:translateY(-5px)}}@keyframes blink{0%,100%{opacity:1}50%{opacity:0}}`}</style>
    </div>
  </>);
}

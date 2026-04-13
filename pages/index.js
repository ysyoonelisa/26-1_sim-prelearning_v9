import Head from "next/head";

export default function Home() {
  const scenarios = [
    { num: 1, title: "수술", day: "수요일", path: "/s1" },
    { num: 2, title: "소아", day: "목요일", path: "/s2" },
    { num: 3, title: "지역사회", day: "수요일", path: "/s3" },
    { num: 4, title: "감염", day: "목요일", path: "/s4" },
  ];

  return (<>
    <Head><title>사전학습 AI — 시나리오 선택</title><meta name="viewport" content="width=device-width, initial-scale=1" /></Head>
    <div style={{minHeight:"100vh",background:"#F7F6F3",display:"flex",alignItems:"center",justifyContent:"center",fontFamily:"'Apple SD Gothic Neo','Malgun Gothic',sans-serif",padding:20}}>
      <div style={{width:"100%",maxWidth:500,background:"#fff",borderRadius:16,padding:"40px 32px",boxShadow:"0 4px 12px rgba(0,0,0,0.08)",border:"1px solid #E5E2DC"}}>
        <div style={{textAlign:"center",marginBottom:32}}>
          <div style={{width:56,height:56,borderRadius:14,background:"#E3EDF5",display:"flex",alignItems:"center",justifyContent:"center",margin:"0 auto 16px",fontSize:28}}>📚</div>
          <h1 style={{fontSize:22,fontWeight:700,color:"#2C2C2C",margin:"0 0 6px"}}>사전학습 AI</h1>
          <p style={{fontSize:14,color:"#6B6B6B",margin:0}}>해당 시나리오를 선택하세요</p>
        </div>
        <div style={{display:"flex",flexDirection:"column",gap:12}}>
          {scenarios.map(s => (
            <a key={s.num} href={s.path} style={{display:"block",padding:"16px 20px",background:"#F7F6F3",borderRadius:12,border:"1px solid #E5E2DC",textDecoration:"none",transition:"all 0.2s"}}
              onMouseEnter={e=>{e.currentTarget.style.borderColor="#1B4965";e.currentTarget.style.background="#E3EDF5"}}
              onMouseLeave={e=>{e.currentTarget.style.borderColor="#E5E2DC";e.currentTarget.style.background="#F7F6F3"}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                <div>
                  <div style={{fontSize:15,fontWeight:700,color:"#1B4965"}}>시나리오 {s.num}</div>
                  <div style={{fontSize:13,color:"#6B6B6B",marginTop:2}}>{s.title}</div>
                </div>
                <span style={{fontSize:12,color:"#999",background:"#fff",padding:"2px 8px",borderRadius:6}}>{s.day}</span>
              </div>
            </a>
          ))}
        </div>
        <p style={{fontSize:12,color:"#999",textAlign:"center",marginTop:20}}>
          LMS에서 안내된 시나리오 링크로 직접 접속할 수도 있습니다.
        </p>
      </div>
    </div>
  </>);
}

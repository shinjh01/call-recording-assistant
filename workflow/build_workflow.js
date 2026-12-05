// call_workflow.json 생성기 (n8n 3.4.1 노드 스키마 기준으로 확인함)
// 사용: node workflow/build_workflow.js  →  call-automation/call_workflow.json
// 비밀값은 넣지 않는다. Webhook Header Auth credential은 id/name만 참조하고 값은 setup.ps1이 .env에서 넣는다.
// Gemini·Gmail·Google Calendar credential은 비워 두고 사용자가 n8n 웹 UI에서 연결한다.
const fs = require('fs');
const path = require('path');

const WORKFLOW_ID = 'callRecordFlow01';
const HEADER_CRED = { id: 'callRecordApiKey', name: 'x-api-key (통화 녹음 Webhook)' };
// gemini-2.5-flash는 2026-12 기준 신규 사용자에게 막혀 있음. 이 키에서 실제로 동작 확인한 모델.
const GEMINI_MODEL = 'models/gemini-3.5-flash';
const RESEARCH_MODEL = 'models/gemini-3.5-flash-lite';
// 기본 모델이 과부하(503)로 계속 실패하면 이 모델이 대신 분석
const FALLBACK_MODEL = 'models/gemini-3.5-flash-lite';
// Gemini 쪽 일시 과부하(503)·한도(429)에 대비한 자동 재시도
// 텔레그램으로 받을 내 채팅 ID (@userinfobot의 Id). 봇 토큰은 넣지 않는다 → n8n UI credential.
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID || '';
const RETRY = { retryOnFail: true, maxTries: 5, waitBetweenTries: 5000 };
const N = {
  webhook: '통화 녹음 수신',
  file: '녹음 파일 확인',
  gemini: 'Gemini 통화 분석',
  refetch: '녹음 다시 가져오기',
  geminiFb: 'Gemini 대체 분석',
  parse: '통화 분석 결과',
  ifEmail: '메일 필요?',
  email: '후속 메일 초안',
  ifCal: '일정 필요?',
  cal: '캘린더 일정 등록',
  ifResearch: '자료조사 필요?',
  research: 'Gemini 자료조사',
  report: '통합 리포트 작성',
  tgReport: '텔레그램 리포트',
  tgFile: '텔레그램 대화록 파일',
  tgFail: '텔레그램 실패 알림',
};
const A = `$('${N.parse}').item.json`; // 분석 결과 참조 (분기 뒤에서도 사용)

const analysisPrompt = `=당신은 한국어 비즈니스 통화 분석 비서입니다. 첨부된 통화 녹음을 직접 듣고 분석하세요.
오늘 날짜(한국 시간): {{ $now.setZone('Asia/Seoul').toFormat('yyyy-MM-dd (cccc)') }}
현재 시각: {{ $now.setZone('Asia/Seoul').toISO() }}

[전제]
이 녹음은 통화 당사자 중 한 명이 자기 휴대폰으로 녹음해 보낸 것입니다. 이 사람을 "나"라고 부릅니다.
당신은 "나"의 비서이며, 모든 요약·할 일·메일·일정은 "나"의 입장에서 작성합니다.
"나"는 대화 맥락으로 판단하세요(예: "여보세요, ○○입니다"라고 전화를 받는 쪽, 상대가 이름이나 직함으로 부르는 쪽). 끝까지 불확실하면 상대에게 용건을 듣는 쪽을 "나"로 봅니다.
회사·기관·병원·가게 담당자가 면접·예약·배송·합격 등을 안내하는 통화라면 "나"는 안내하는 담당자가 아니라 안내를 받는 사람(지원자·고객)입니다. 상대가 "○○님"이라고 부르는 사람이 "나"입니다.

[작업]
1. 통화 전체를 화자별로 빠짐없이 전사하세요. 이름을 알 수 없으면 "화자1", "화자2"로 표기하세요.
2. 아래 스키마의 JSON 객체 하나만 출력하세요. 코드블록 표시, 설명 문장, 주석을 절대 붙이지 마세요. 첫 글자는 { 마지막 글자는 } 여야 합니다.

[스키마]
{
  "me": "전사에서 '나'에 해당하는 화자 이름",
  "call_type": "면접 | 미팅·약속 | 업무 협의 | 예약·접수 | 배송·AS | 안내·공지 | 개인 | 기타 중 하나",
  "counterpart": "상대방 이름·소속·직함 (알 수 없으면 \"\")",
  "title": "통화를 대표하는 짧은 제목 (30자 이내)",
  "transcript": [ { "speaker": "화자1", "text": "발화 내용" } ],
  "summary": "통화 핵심 요약 3~5줄 (줄마다 \\n으로 구분)",
  "key_info": [ "나중에 다시 찾아볼 구체 정보: 날짜·시간, 주소·장소, 전화번호, 금액, 담당자, 예약·주문 번호 등 (항목: 값)" ],
  "action_items": [ "내가 해야 할 일 (기한이 있으면 함께)" ],
  "prep_items": [ "약속·면접 전에 준비하거나 챙길 것 (준비물, 복장, 제출 서류 등)" ],
  "email_needed": false,
  "recipient_email": "",
  "email_subject": "",
  "email_body": "",
  "calendar_needed": false,
  "event_title": "",
  "start_time": "",
  "end_time": "",
  "location": "",
  "research_needed": false,
  "research_type": "",
  "research_query": "",
  "research_context": ""
}

[판단 기준 — 보수적으로, 애매하면 false]
- email_needed: 통화 후 "나"가 상대방(또는 상대가 지정한 사람)에게 메일로 보낼 일(자료 송부, 확인 요청, 일정 확정 안내, 합의 내용 정리 등)이 분명히 있으면 true. 상대방이 "나"에게 보내기로 한 메일만 있으면 false. "나중에 연락드릴게요" 같은 인사말은 false.
- calendar_needed: 날짜(요일·"내일" 등 포함)가 특정된 미팅·면접·약속·예약·마감이 합의되었으면 true. "언제 밥 한번 먹자", "다음에 보자"처럼 날짜가 없는 말은 false.
- research_needed: 아래 중 하나일 때만 true. 단순 안부·공지·이미 아는 내용이면 false.
  · company: 면접·미팅 상대 회사/기관을 미리 알아두면 도움이 될 때 (면접이면 항상 true)
  · restaurant: 식사·커피 약속이고 만날 장소(역·동네·건물)가 나왔을 때, 그 근처 맛집·카페 추천
  · info: 통화 중 모르는 개념·제품·시장 정보·규정·업체 비교를 알아봐야 할 때

[작성 규칙]
- 녹음에 없는 내용을 지어내지 마세요. 모든 텍스트 값은 한국어로 씁니다.
- recipient_email: "나"가 보낼 메일의 받는 사람 주소로, 통화 중 명시적으로 말한 주소만 씁니다. 없으면 "".
- email_subject, email_body: email_needed가 true일 때만 작성. 반드시 "나"가 보내는 메일로 씁니다(상대방 입장으로 쓰지 않음). email_body는 인사-본론-맺음 구조의 정중한 비즈니스 메일이며 서명은 넣지 않습니다.
- event_title: 앞에 유형을 붙입니다. 예) "[면접] ○○전자 1차 면접", "[미팅] 김민수 과장", "[예약] ○○치과", "[마감] 견적서 제출".
- start_time, end_time: ISO 8601 형식, 한국 시간 +09:00 (예: 2026-12-03T14:00:00+09:00). "내일", "다음 주 화요일" 같은 표현은 위 오늘 날짜 기준으로 계산합니다. 시각 언급이 없으면 09:00. end_time 언급이 없으면 start_time + 1시간(면접은 소요 시간 언급이 없으면 1시간). calendar_needed가 false면 둘 다 "".
- location: 일정 장소(주소·건물·역·화상회의 등). 없으면 "".
- key_info, prep_items: 해당 없으면 빈 배열 [].
- research_type: research_needed가 true면 company | restaurant | info 중 하나, 아니면 "".
- research_query: Google 검색에 바로 쓸 검색어 1~2개(쉼표 구분). research_needed가 false면 "".
- research_context: 무엇을 어떤 조건으로 조사할지 2줄 이내 (예: "강남역 근처, 4명, 조용한 룸 일식, 1인 5만원대" / "○○전자 영업직 1차 면접 대비"). research_needed가 false면 "".`;

const researchPrompt = `=당신은 리서치 비서입니다. Google 검색으로 최신 정보를 찾아 핵심만 한국어로 정리하세요.

조사 유형: {{ ${A}.research_type || 'info' }}
검색어: {{ ${A}.research_query }}
조건·맥락: {{ ${A}.research_context }}
관련 일정: {{ ${A}.event_title }} {{ ${A}.start_time }} {{ ${A}.location }}

[규칙]
- 서론·인사 없이 바로 본론. 마크다운 기호(#, **) 없이 일반 텍스트로 씁니다.
- 지어내지 말고, 확인 못 한 항목은 "확인 필요"로 적습니다. 출처가 있으면 항목 끝에 사이트명.
- 휴대폰에서 30초 안에 읽히게 900자 이내로 압축합니다.

[유형별 형식]
company (면접·미팅 상대 회사):
  1. 회사 한 줄 소개 (업종, 규모, 주력 사업)
  2. 최근 소식 2~3개 (날짜와 함께)
  3. 면접·미팅에서 써먹을 포인트 / 예상 질문 2~3개
  4. 찾아가는 길 (장소가 있으면 가까운 역, 소요 시간)
restaurant (약속 장소 근처):
  조건에 맞는 곳 딱 3곳. 각각 [상호 / 위치(역에서 도보 몇 분) / 대표 메뉴·가격대 / 추천 이유 / 영업시간·예약 여부]
info (일반 조사):
  1. 핵심 결론 3줄
  2. 판단에 필요한 사실·수치 (가격, 조건, 장단점, 일정)
  3. 다음에 확인할 것 1~2개`;

const fileCheckCode = `// 아이폰 단축어가 보낸 녹음 파일을 확인하고 Gemini가 받는 MIME 형식으로 맞춘다.
const out = [];
for (const item of $input.all()) {
  const bin = item.binary || {};
  const key = bin.file ? 'file' : Object.keys(bin)[0];
  if (!key) {
    throw new Error('녹음 파일이 없습니다. multipart 필드 이름을 "file"로 보내거나, 요청 본문에 파일 자체를 넣어 보내세요.');
  }
  const f = bin[key];
  const name = String(f.fileName || '').toLowerCase();
  const mime = String(f.mimeType || '').toLowerCase();
  // iOS는 .m4a를 audio/x-m4a 또는 application/octet-stream으로 보내는 경우가 많다.
  if (name.endsWith('.m4a') || ['', 'audio/x-m4a', 'audio/m4a', 'audio/mp4a-latm', 'application/octet-stream'].includes(mime)) {
    f.mimeType = 'audio/mp4';
  }
  if (!/^(audio|video)\\//.test(f.mimeType)) {
    throw new Error('오디오 파일이 아닙니다: ' + f.mimeType);
  }
  out.push({
    json: {
      file_name: f.fileName || 'recording.m4a',
      mime_type: f.mimeType,
      file_size: f.fileSize || '',
      received_at: $now.setZone('Asia/Seoul').toFormat('yyyy-MM-dd HH:mm:ss'),
    },
    binary: { file: f },
  });
}
return out;`;

const parseCode = `// Gemini 응답 텍스트에서 JSON을 안전하게 꺼내고 값의 형식을 정리한다.
// 파싱에 실패해도 멈추지 않고, 원문을 통합 리포트에 남긴다.
const res = $input.first().json;
const parts = (res.content && res.content.parts) || [];
let raw = parts.filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join('').trim();
if (!raw && typeof res.text === 'string') raw = res.text.trim();
const finish = res.finishReason || '';

function extractJson(s) {
  let t = s.replace(/^\\uFEFF/, '').trim();
  const fence = t.match(/\`\`\`(?:json)?\\s*([\\s\\S]*?)\`\`\`/i);
  if (fence) t = fence[1].trim();
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (!t) throw new Error('Gemini 응답이 비어 있습니다 (Gemini 노드가 꺼져 있거나 credential이 연결되지 않았을 수 있음)');
  if (a === -1 || b <= a) throw new Error('응답에서 JSON 객체를 찾지 못했습니다');
  t = t.slice(a, b + 1);
  try {
    return JSON.parse(t);
  } catch (e) {
    return JSON.parse(t.replace(/,\\s*([}\\]])/g, '$1')); // 끝 쉼표 보정
  }
}

let d = {};
let parseError = '';
try {
  d = extractJson(raw);
} catch (e) {
  parseError = e.message + (finish && finish !== 'STOP' ? ' (finishReason: ' + finish + ')' : '');
}

const str = (v) => (v === null || v === undefined ? '' : String(v).trim());
const bool = (v) => v === true || /^(true|yes|y|1|예|네)$/i.test(str(v));
const list = (v) => (Array.isArray(v) ? v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : str(x))).filter(Boolean) : str(v) ? [str(v)] : []);
const toKst = (v) => {
  const s = str(v);
  if (!s) return '';
  const dt = DateTime.fromISO(s, { zone: 'Asia/Seoul', setZone: true });
  return dt.isValid ? dt.setZone('Asia/Seoul').toISO({ suppressMilliseconds: true }) : '';
};

let transcript = '';
if (Array.isArray(d.transcript)) {
  transcript = d.transcript
    .map((t) => (typeof t === 'string' ? t : (str(t.speaker) || '화자') + ': ' + str(t.text)))
    .join('\\n');
} else {
  transcript = str(d.transcript);
}

const notes = [];
let start = toKst(d.start_time);
let end = toKst(d.end_time);
if (start && (!end || DateTime.fromISO(end) <= DateTime.fromISO(start))) {
  end = DateTime.fromISO(start).plus({ hours: 1 }).setZone('Asia/Seoul').toISO({ suppressMilliseconds: true });
}
let calendarNeeded = bool(d.calendar_needed);
if (calendarNeeded && !start) {
  calendarNeeded = false;
  notes.push('일정 등록 건너뜀: 시작 일시를 해석하지 못함 (' + (str(d.start_time) || '값 없음') + ')');
}

let recipient = str(d.recipient_email);
if (recipient && !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(recipient)) {
  notes.push('메일 주소 형식이 올바르지 않아 수신자를 비움: ' + recipient);
  recipient = '';
}
let emailNeeded = bool(d.email_needed);
if (emailNeeded && !str(d.email_body)) {
  emailNeeded = false;
  notes.push('후속 메일 건너뜀: 본문 초안이 비어 있음');
}
const RTYPES = ['company', 'restaurant', 'info'];
let researchType = str(d.research_type).toLowerCase();
if (!RTYPES.includes(researchType)) researchType = 'info';
let researchNeeded = bool(d.research_needed);
if (researchNeeded && !str(d.research_query)) {
  researchNeeded = false;
  notes.push('자료조사 건너뜀: 조사 주제가 비어 있음');
}

const meta = $('${N.file}').first().json;
let usedFallback = false;
try { usedFallback = $('${N.geminiFb}').isExecuted; } catch (e) {}
return [{
  json: {
    model: usedFallback ? '${FALLBACK_MODEL.replace('models/', '')} (대체 모델)' : '${GEMINI_MODEL.replace('models/', '')}',
    me: str(d.me),
    call_type: str(d.call_type) || '기타',
    counterpart: str(d.counterpart),
    title: str(d.title) || str(d.event_title) || (parseError ? '분석 실패' : '통화 요약'),
    summary: str(d.summary),
    transcript,
    key_info: list(d.key_info),
    action_items: list(d.action_items),
    prep_items: list(d.prep_items),
    email_needed: emailNeeded,
    recipient_email: recipient,
    email_subject: str(d.email_subject) || str(d.title) || '통화 관련 후속 안내',
    email_body: str(d.email_body),
    calendar_needed: calendarNeeded,
    event_title: str(d.event_title) || str(d.title) || '통화 후속 일정',
    start_time: start,
    end_time: end,
    location: str(d.location),
    research_needed: researchNeeded,
    research_type: researchNeeded ? researchType : '',
    research_query: str(d.research_query),
    research_context: str(d.research_context),
    notes,
    parse_error: parseError,
    raw_response: parseError ? raw : '',
    file_name: meta.file_name,
    received_at: meta.received_at,
  },
}];`;

const reportCode = `// 통화 요약 + 처리 결과 + 자료조사 + 전체 대화록을 하나의 메일 본문으로 합친다.
const a = $('${N.parse}').first().json;
const ran = (name) => {
  try { return $(name).isExecuted ? $(name).first().json : undefined; } catch (e) { return undefined; }
};
const textOf = (r) => (r ? r.mergedResponse || ((r.content && r.content.parts) || []).filter((p) => p.text && !p.thought).map((p) => p.text).join('') : '');

const draft = a.email_needed ? ran('${N.email}') : undefined;
const event = a.calendar_needed ? ran('${N.cal}') : undefined;
const researchRun = a.research_needed ? ran('${N.research}') : undefined;
const research = textOf(researchRun).trim();
const researchError = researchRun && researchRun.error ? String(researchRun.error) : '';

const L = [];
const subject = '[통화분석] ' + a.title;
// 텔레그램 메시지(최대 4096자)와 전체 대화록 .txt 파일을 함께 만든다
const out = (fileText) => {
  let text = L.join('\\n').trim();
  if (text.length > 3800) text = text.slice(0, 3800) + '\\n…(길어서 잘림)';
  text += '\\n\\n📎 전체 대화록은 아래 파일';
  const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const lines = esc(text).split('\\n');
  lines[0] = '<b>' + lines[0] + '</b>';
  text = lines.join('\\n');
  const stamp = String(a.received_at || '').replace(/[^0-9]/g, '').slice(0, 12) || 'call';
  return [{
    json: { subject, tg_text: text },
    binary: { data: { data: Buffer.from(fileText, 'utf8').toString('base64'), mimeType: 'text/plain', fileName: 'call_' + stamp + '.txt', fileExtension: 'txt' } },
  }];
};
L.push('📞 ' + a.title);
L.push('수신 시각: ' + a.received_at + '  |  파일: ' + a.file_name + (a.me ? '  |  나: ' + a.me : '') + (a.model ? '  |  분석 모델: ' + a.model : ''));
L.push('');
if (a.parse_error) {
  L.push('■ 분석 오류');
  L.push('Gemini 응답을 JSON으로 해석하지 못했습니다: ' + a.parse_error);
  L.push('');
  L.push('■ Gemini 원문 응답');
  L.push(a.raw_response || '(비어 있음)');
  return out(a.raw_response || '(비어 있음)');
}
L.push('유형: ' + a.call_type + (a.counterpart ? '  |  상대: ' + a.counterpart : ''));
L.push('');
L.push('■ 핵심 요약');
L.push(a.summary || '(없음)');
L.push('');
if (a.key_info.length) {
  L.push('■ 중요 정보');
  L.push(a.key_info.map((x) => '- ' + x).join('\\n'));
  L.push('');
}
L.push('■ 할 일');
L.push(a.action_items.length ? a.action_items.map((x) => '- ' + x).join('\\n') : '- 없음');
L.push('');
if (a.prep_items.length) {
  L.push('■ 준비할 것');
  L.push(a.prep_items.map((x) => '- ' + x).join('\\n'));
  L.push('');
}
L.push('■ 자동 처리 결과');
L.push('- 후속 메일 초안: ' + (a.email_needed ? (draft ? 'Gmail 임시보관함에 생성 https://mail.google.com/mail/u/0/#drafts' : '생성 실패') + ' (수신자: ' + (a.recipient_email || '미지정') + ', 제목: ' + a.email_subject + ')' : '필요 없음'));
L.push('- 캘린더 일정: ' + (a.calendar_needed ? (event ? '등록함' : '등록 실패') + ' - ' + a.event_title + ' (' + a.start_time + ' ~ ' + a.end_time + (a.location ? ', ' + a.location : '') + ')' + (event && event.htmlLink ? ' ' + event.htmlLink : '') : '필요 없음'));
L.push('- 자료조사: ' + (a.research_needed ? (research ? '완료' : researchError ? '실패 - ' + researchError : '결과 없음') + ' (' + a.research_query + ')' : '필요 없음'));
for (const n of a.notes) L.push('- 참고: ' + n);
if (research) {
  L.push('');
  L.push('■ 자료조사 결과');
  L.push(research);
}
return out(a.transcript || '(전사 결과 없음)');`;

const ifNode = (name, field, pos) => ({
  parameters: {
    conditions: {
      options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 4 },
      conditions: [{
        id: `${field}-is-true`,
        leftValue: `={{ ${A}.${field} }}`,
        rightValue: '',
        operator: { type: 'boolean', operation: 'true', singleValue: true },
      }],
      combinator: 'and',
    },
    looseTypeValidation: true,
    options: {},
  },
  id: `if-${field}`,
  name,
  type: 'n8n-nodes-base.if',
  typeVersion: 2.4,
  position: pos,
});

const nodes = [
  {
    parameters: {
      httpMethod: 'POST',
      path: 'call-record',
      authentication: 'headerAuth',
      responseMode: 'onReceived',
      options: { binaryPropertyName: 'file' },
    },
    id: 'webhook-call-record',
    name: N.webhook,
    type: 'n8n-nodes-base.webhook',
    typeVersion: 2.2,
    position: [0, 300],
    webhookId: '5f0c2a1e-8d4b-4c7a-9e3f-c411ca11ec0d',
    credentials: { httpHeaderAuth: HEADER_CRED },
  },
  {
    parameters: { jsCode: fileCheckCode },
    id: 'code-file-check',
    name: N.file,
    type: 'n8n-nodes-base.code',
    typeVersion: 2,
    position: [220, 300],
  },
  {
    parameters: {
      resource: 'audio',
      operation: 'analyze',
      modelId: { __rl: true, value: GEMINI_MODEL, mode: 'list', cachedResultName: GEMINI_MODEL },
      text: analysisPrompt,
      inputType: 'binary',
      binaryPropertyName: 'file',
      simplify: true,
      options: { maxOutputTokens: 32768 },
    },
    id: 'gemini-audio-analyze',
    name: N.gemini,
    type: '@n8n/n8n-nodes-langchain.googleGemini',
    typeVersion: 1.2,
    position: [440, 300],
    ...RETRY,
    maxTries: 3,
    // 재시도까지 실패하면 오류 출력 → 대체 모델로
    onError: 'continueErrorOutput',
  },
  {
    // 오류 출력에는 녹음 파일이 없을 수 있어서 원본 녹음을 다시 꺼낸다
    parameters: { jsCode: `return $('${N.file}').all();` },
    id: 'code-refetch-audio',
    name: N.refetch,
    type: 'n8n-nodes-base.code',
    typeVersion: 2,
    position: [660, 500],
  },
  {
    parameters: {
      resource: 'audio',
      operation: 'analyze',
      modelId: { __rl: true, value: FALLBACK_MODEL, mode: 'list', cachedResultName: FALLBACK_MODEL },
      text: analysisPrompt,
      inputType: 'binary',
      binaryPropertyName: 'file',
      simplify: true,
      options: { maxOutputTokens: 32768 },
    },
    id: 'gemini-audio-analyze-fallback',
    name: N.geminiFb,
    type: '@n8n/n8n-nodes-langchain.googleGemini',
    typeVersion: 1.2,
    position: [880, 500],
    ...RETRY,
    // 대체 모델까지 실패하면 텔레그램으로 실패 알림
    onError: 'continueErrorOutput',
  },
  {
    parameters: { jsCode: parseCode },
    id: 'code-parse',
    name: N.parse,
    type: 'n8n-nodes-base.code',
    typeVersion: 2,
    position: [660, 300],
  },
  ifNode(N.ifEmail, 'email_needed', [880, 300]),
  {
    parameters: {
      resource: 'draft',
      operation: 'create',
      subject: `={{ ${A}.email_subject }}`,
      emailType: 'text',
      message: `={{ ${A}.email_body }}`,
      options: { sendTo: `={{ ${A}.recipient_email }}` },
    },
    id: 'gmail-followup-draft',
    name: N.email,
    type: 'n8n-nodes-base.gmail',
    typeVersion: 2.2,
    position: [1100, 200],
  },
  ifNode(N.ifCal, 'calendar_needed', [1320, 300]),
  {
    parameters: {
      calendar: { __rl: true, value: 'primary', mode: 'id' },
      start: `={{ ${A}.start_time }}`,
      end: `={{ ${A}.end_time }}`,
      useDefaultReminders: true,
      additionalFields: {
        summary: `={{ ${A}.event_title }}`,
        location: `={{ ${A}.location }}`,
        description: `={{ (${A}.counterpart ? '상대: ' + ${A}.counterpart + '\\n\\n' : '') + ${A}.summary + (${A}.key_info.length ? '\\n\\n중요 정보:\\n' + ${A}.key_info.map(x => '- ' + x).join('\\n') : '') + (${A}.prep_items.length ? '\\n\\n준비할 것:\\n' + ${A}.prep_items.map(x => '- ' + x).join('\\n') : '') + (${A}.action_items.length ? '\\n\\n할 일:\\n' + ${A}.action_items.map(x => '- ' + x).join('\\n') : '') }}`,
      },
    },
    id: 'gcal-create-event',
    name: N.cal,
    type: 'n8n-nodes-base.googleCalendar',
    typeVersion: 1.4,
    position: [1540, 200],
  },
  ifNode(N.ifResearch, 'research_needed', [1760, 300]),
  {
    parameters: {
      modelId: { __rl: true, value: RESEARCH_MODEL, mode: 'list', cachedResultName: RESEARCH_MODEL },
      messages: { values: [{ content: researchPrompt }] },
      builtInTools: { googleSearch: true },
      options: { includeMergedResponse: true, maxOutputTokens: 8192 },
    },
    id: 'gemini-research',
    name: N.research,
    type: '@n8n/n8n-nodes-langchain.googleGemini',
    typeVersion: 1.2,
    position: [1980, 200],
    ...RETRY,
    // 자료조사가 실패해도(무료 한도 등) 통합 리포트는 저장되게 계속 진행
    onError: 'continueRegularOutput',
  },
  {
    parameters: { jsCode: reportCode },
    id: 'code-report',
    name: N.report,
    type: 'n8n-nodes-base.code',
    typeVersion: 2,
    position: [2200, 300],
  },
  {
    parameters: {
      chatId: TELEGRAM_CHAT_ID,
      text: '={{ $json.tg_text }}',
      additionalFields: { appendAttribution: false, disable_web_page_preview: true, parse_mode: 'HTML' },
    },
    id: 'telegram-report',
    name: N.tgReport,
    type: 'n8n-nodes-base.telegram',
    typeVersion: 1.2,
    position: [2420, 200],
    ...RETRY,
    onError: 'continueRegularOutput',
  },
  {
    parameters: {
      operation: 'sendDocument',
      chatId: TELEGRAM_CHAT_ID,
      binaryData: true,
      binaryPropertyName: 'data',
      additionalFields: { caption: '전체 대화록' },
    },
    id: 'telegram-transcript-file',
    name: N.tgFile,
    type: 'n8n-nodes-base.telegram',
    typeVersion: 1.2,
    position: [2420, 400],
    ...RETRY,
    onError: 'continueRegularOutput',
  },
  {
    parameters: {
      chatId: TELEGRAM_CHAT_ID,
      text: `=❌ 통화 분석 실패 (두 모델 모두 실패)
파일: {{ $('${N.file}').first().json.file_name }}
받은 시각: {{ $('${N.file}').first().json.received_at }}
이유: {{ String(($json.error && ($json.error.message || $json.error.description)) || $json.error || $json.message || '알 수 없음').slice(0, 300).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') }}

Gemini가 붐비는 중일 수 있어요. 잠시 뒤 녹음을 다시 보내 주세요.`,
      additionalFields: { appendAttribution: false, parse_mode: 'HTML' },
    },
    id: 'telegram-fail-alert',
    name: N.tgFail,
    type: 'n8n-nodes-base.telegram',
    typeVersion: 1.2,
    position: [1100, 600],
    ...RETRY,
  },
];

// n8n 3.x는 credential이 비어 있는 노드가 있으면 워크플로우 게시(publish)를 거부한다.
// 비밀값을 넣지 않기 위해 Google/Gemini 노드는 꺼진 상태로 임포트하고, 사용자가 웹 UI에서
// credential을 연결한 뒤 켠다. 꺼진 노드는 입력을 그대로 통과시키므로 Webhook 시험은 끝까지 실행된다.
const NEEDS_USER = {
  [N.gemini]: '통화 녹음을 Gemini로 분석 (3번 실패하면 대체 모델로) — 처음엔 꺼짐: Gemini API credential 연결 후 켜기',
  [N.geminiFb]: '기본 모델이 붐빌 때 대신 분석 — 처음엔 꺼짐: Gemini API credential 연결 후 켜기',
  [N.email]: '"나"가 보낼 후속 메일을 임시보관함에 — 처음엔 꺼짐: Gmail OAuth2 연결 후 켜기',
  [N.cal]: '내 캘린더에 일정 등록 — 처음엔 꺼짐: Calendar OAuth2 연결 + 캘린더 선택 후 켜기',
  [N.research]: 'Google 검색 자료조사 (실패해도 리포트는 저장) — 처음엔 꺼짐: Gemini API credential 연결 후 켜기',
  [N.tgReport]: '요약 리포트를 내 텔레그램으로 — 처음엔 꺼짐: Telegram API credential(봇 토큰) 연결 + Chat ID 확인 후 켜기',
  [N.tgFile]: '전체 대화록 .txt를 텔레그램으로 — 처음엔 꺼짐: Telegram API credential 연결 후 켜기',
  [N.tgFail]: '분석이 끝내 실패하면 텔레그램 알림 — 처음엔 꺼짐: Telegram API credential 연결 후 켜기',
};
for (const node of nodes) {
  if (NEEDS_USER[node.name]) Object.assign(node, { disabled: true, notes: NEEDS_USER[node.name], notesInFlow: true });
}
// Calendar ID는 이메일 형식만 허용(primary 불가) → 웹 UI 목록에서 고르도록 비워 둔다.
nodes.find((n) => n.name === N.cal).parameters.calendar = { __rl: true, value: '', mode: 'list' };

const to = (node) => ({ node, type: 'main', index: 0 });
const connections = {
  [N.webhook]: { main: [[to(N.file)]] },
  [N.file]: { main: [[to(N.gemini)]] },
  [N.gemini]: { main: [[to(N.parse)], [to(N.refetch)]] },
  [N.refetch]: { main: [[to(N.geminiFb)]] },
  [N.geminiFb]: { main: [[to(N.parse)], [to(N.tgFail)]] },
  [N.parse]: { main: [[to(N.ifEmail)]] },
  [N.ifEmail]: { main: [[to(N.email)], [to(N.ifCal)]] },
  [N.email]: { main: [[to(N.ifCal)]] },
  [N.ifCal]: { main: [[to(N.cal)], [to(N.ifResearch)]] },
  [N.cal]: { main: [[to(N.ifResearch)]] },
  [N.ifResearch]: { main: [[to(N.research)], [to(N.report)]] },
  [N.research]: { main: [[to(N.report)]] },
  [N.report]: { main: [[to(N.tgReport), to(N.tgFile)]] },
};

const workflow = {
  id: WORKFLOW_ID,
  name: '통화 녹음 업무 자동화',
  nodes,
  connections,
  pinData: {},
  active: false,
  settings: {
    executionOrder: 'v1',
    timezone: 'Asia/Seoul',
    saveDataErrorExecution: 'all',
    saveDataSuccessExecution: 'all',
    saveManualExecutions: true,
    saveExecutionProgress: true,
  },
  meta: { n8nVersion: '3.4.1' },
};

const outFile = path.join(__dirname, '..', 'call_workflow.json');
fs.writeFileSync(outFile, JSON.stringify(workflow, null, 2) + '\n', 'utf8');
console.log('wrote', outFile);

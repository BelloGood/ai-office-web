// AI 비서실 대시보드 (AI 작성). 서버·에이전트가 준 글은 textContent 로만 넣는다.
(function () {
  "use strict";
  const cfg = window.CONFIG || {};
  const $ = (id) => document.getElementById(id);
  const AGENTS = {
    muse: { name: "뮤즈", icon: "🪶" },
    pickle: { name: "피클", icon: "🥒" },
    blue: { name: "블루피클", icon: "🔵" },
    white: { name: "화이트피클", icon: "⚪" },
    "blue-muse": { name: "블루뮤즈", icon: "💙" },
    "white-muse": { name: "화이트뮤즈", icon: "🤍" },
  };
  // 서버 source -> 말풍선 주인. 아는 에이전트 source 는 그대로, 나머지(web·agent-room)는 뮤즈.
  const agentOf = (source) => (AGENTS[source] ? source : "muse");
  const store = {
    get: (k, d) => sessionStorage.getItem(k) ?? d,
    set: (k, v) => sessionStorage.setItem(k, v),
  };
  let deskTimer = null;
  let roomTimer = null;
  let hiddenHistory = [];

  // ---------- 회의 참여자 ----------
  // 화면에 보이는 순서(AGENTS 키 순서)대로 돌며, 서버도 받은 순서대로 돌린다.
  const ALL = Object.keys(AGENTS);
  const DEFAULT_CHOSEN = ["muse", "pickle", "blue", "white"];   // 지금 연결 완료된 4명

  function chosenParticipants() {
    const raw = store.get("participants", "");
    if (!raw) return DEFAULT_CHOSEN.slice();
    let list;
    try { list = JSON.parse(raw); } catch (e) { return DEFAULT_CHOSEN.slice(); }
    if (!Array.isArray(list)) return DEFAULT_CHOSEN.slice();
    return ALL.filter((k) => list.includes(k));   // 아는 이름만, 화면 순서대로
  }

  function saveParticipants(list) {
    store.set("participants", JSON.stringify(ALL.filter((k) => list.includes(k))));
  }

  function paintParticipants() {
    const chosen = chosenParticipants();
    const box = $("participants");
    box.replaceChildren(el("span", "label", "참여자"));
    for (const key of ALL) {
      const chip = el("button", "chip", AGENTS[key].icon + " " + AGENTS[key].name);
      chip.type = "button";
      chip.dataset.participant = key;
      chip.setAttribute("aria-pressed", String(chosen.includes(key)));
      box.append(chip);
    }
  }

  async function api(path, body) {
    const res = await fetch(cfg.RELAY_URL.replace(/\/$/, "") + path, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + store.get("token", "") },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) { logout(); throw new Error("다시 로그인하세요"); }
    if (res.status === 429) throw new Error("요청이 많아요. " + (res.headers.get("Retry-After") || 60) + "초 뒤에");
    if (!res.ok) throw new Error("요청 실패 (" + res.status + ")");
    return res.json();
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function bubble(who, text, turn) {
    const me = who === "me";
    const wrap = el("div", "msg " + who);
    wrap.append(el("div", "avatar", me ? "🙂" : AGENTS[who].icon));
    const body = el("div");
    const name = el("div", "name", me ? "나" : AGENTS[who].name);
    if (turn) name.append(el("span", "turn", "  회의 " + turn));
    body.append(name, el("div", "bubble", text));
    wrap.append(body);
    return wrap;
  }

  // ---------- 채팅방 ----------
  function renderRoom(items) {
    const after = Number(store.get("hideBefore", "0"));
    const log = $("room-log");
    const nearBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 120;
    log.replaceChildren();
    let waiting = false;
    for (const item of items) {
      if (item.source === "web" || item.created_at <= after) continue;
      const who = agentOf(item.source);
      const turn = item.meeting_id ? item.turn_index + "/" + item.max_turns : "";
      if (!item.meeting_id) log.append(bubble("me", item.message));
      else if (item.turn_index === 1) log.append(bubble("me", item.topic, turn));
      else log.append(el("div", "badge", "🤝 회의 " + turn + " · " + AGENTS[who].name + "에게 전달 중"));
      if (item.status === "done") log.append(bubble(who, item.reply, turn));
      else waiting = true;
    }
    $("status").textContent = waiting ? "다음 답변을 기다려요" : "";
    if (nearBottom) window.scrollTo(0, document.body.scrollHeight);
  }

  async function syncRoom() {
    try {
      const { items } = await api("/api/agent-chat/feed");
      renderRoom(items);
      const seen = items.filter((i) => i.status === "done" && !i.acked && i.source !== "web").map((i) => i.id);
      if (seen.length) await api("/api/muse-chat/ack", { ids: seen });
    } catch (e) { $("status").textContent = e.message; }
  }

  // ---------- 비서실 지시 ----------
  async function pollDesk() {
    clearTimeout(deskTimer);
    if ($("app").hidden) return;
    let waiting = false;
    try {
      const { items } = await api("/api/agent-chat/feed");
      const log = $("desk-log");
      const mine = items.filter((i) => !i.meeting_id && i.source !== "agent-room");
      log.replaceChildren();
      const done = [];
      for (const item of mine) {
        log.append(bubble("me", item.message));
        if (item.status === "done") {
          log.append(bubble(agentOf(item.source), item.reply));
          if (!item.acked) done.push(item.id);
        } else waiting = true;
      }
      if (done.length) await api("/api/muse-chat/ack", { ids: done });   // 화면에 띄웠으니 바로 확인 처리
      if (!$("desk").hidden) $("status").textContent = waiting ? "답변을 기다려요" : "";
    } catch (e) { $("status").textContent = e.message; waiting = true; }
    if (waiting) deskTimer = setTimeout(pollDesk, 25000);
  }

  // ---------- 화면 ----------
  function paintMode() {
    const meeting = store.get("mode", "single") === "meeting";
    const turns = store.get("turns", "4");
    const chosen = chosenParticipants();
    $("mode-single").setAttribute("aria-pressed", String(!meeting));
    $("mode-meeting").setAttribute("aria-pressed", String(meeting));
    $("turns").hidden = !meeting;
    $("participants").hidden = !meeting;
    $("room-target").hidden = meeting;
    for (const b of $("turns").querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.turns === turns));
    for (const b of $("participants").querySelectorAll(".chip")) b.setAttribute("aria-pressed", String(chosen.includes(b.dataset.participant)));
    $("hint").textContent = !meeting ? "한 명에게 한 번 물어봐요."
      : chosen.length === 0 ? "회의 참여자를 1명 이상 골라 주세요."
        : "선택된 " + chosen.length + "명 × 각 " + turns + "턴 = 총 " + chosen.length * Number(turns) + "턴 회의";
    $("room-input").placeholder = meeting
      ? (chosen.length ? "회의 주제를 적으세요 (" + chosen.length + "명 × 각 " + turns + "턴)" : "회의 주제를 적으세요 (참여자를 고르세요)")
      : "메시지를 적으세요";
  }

  function showTab(tab) {
    store.set("tab", tab);
    $("desk").hidden = tab !== "desk";
    $("room").hidden = tab !== "room";
    for (const b of document.querySelectorAll("nav button")) b.setAttribute("aria-pressed", String(b.dataset.tab === tab));
    $("status").textContent = "";
    clearInterval(roomTimer);
    if (tab === "room") { syncRoom(); roomTimer = setInterval(syncRoom, 28000); }
    else pollDesk();
  }

  function showApp() {
    $("login").hidden = true;
    $("app").hidden = false;
    paintMode();
    showTab(store.get("tab", "desk"));
  }

  function logout() {
    sessionStorage.removeItem("token");
    clearInterval(roomTimer);
    clearTimeout(deskTimer);
    $("desk-log").replaceChildren();
    $("room-log").replaceChildren();
    $("app").hidden = true;
    $("login").hidden = false;
    startGoogle();
  }

  async function send(input, body) {
    const text = input.value.trim();
    if (!text) return false;
    const button = input.form.querySelector('[type="submit"]');
    button.disabled = true;
    try {
      await api("/api/muse-chat/send", { message: text, ...body });
      input.value = "";
      return true;
    } catch (e) { $("status").textContent = e.message; return false; }
    finally { button.disabled = false; }
  }

  function startGoogle() {
    if (!cfg.GOOGLE_CLIENT_ID || !cfg.RELAY_URL) {
      $("login-error").textContent = "config.js 에 GOOGLE_CLIENT_ID 와 RELAY_URL 을 넣어야 해요.";
      return;
    }
    if (!window.google) return;
    google.accounts.id.initialize({
      client_id: cfg.GOOGLE_CLIENT_ID,
      callback: async ({ credential }) => {
        $("login-error").textContent = "확인 중… 서버가 자고 있으면 1분쯤 걸려요.";
        try {
          const { token } = await api("/api/auth/google", { credential });
          store.set("token", token);
          $("login-error").textContent = "";
          showApp();
        } catch (e) { $("login-error").textContent = "로그인 실패: " + e.message; }
      },
    });
    google.accounts.id.renderButton($("google-button"), { theme: "outline", size: "large", locale: "ko" });
  }

  document.querySelectorAll("nav button").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
  $("logout").addEventListener("click", logout);
  $("mode-single").addEventListener("click", () => { store.set("mode", "single"); paintMode(); });
  $("mode-meeting").addEventListener("click", () => { store.set("mode", "meeting"); paintMode(); });
  $("turns").addEventListener("click", (e) => {
    if (e.target.dataset.turns) { store.set("turns", e.target.dataset.turns); paintMode(); }
  });
  $("participants").addEventListener("click", (e) => {
    const key = e.target.dataset ? e.target.dataset.participant : null;
    if (!key || !AGENTS[key]) return;      // 탭 한 번으로 블루뮤즈·화이트뮤즈도 켜고 끈다
    const chosen = chosenParticipants();
    saveParticipants(chosen.includes(key) ? chosen.filter((k) => k !== key) : chosen.concat(key));
    paintMode();
  });
  $("tidy").addEventListener("click", () => {
    hiddenHistory.push(store.get("hideBefore", "0"));
    store.set("hideBefore", String(Date.now() / 1000));
    syncRoom();
  });
  $("restore").addEventListener("click", () => {
    store.set("hideBefore", hiddenHistory.pop() ?? "0");
    syncRoom();
  });
  $("desk-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (await send($("desk-input"), { target: $("desk-target").value })) pollDesk();
  });
  $("room-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const meeting = store.get("mode", "single") === "meeting";
    let body;
    if (meeting) {
      const chosen = chosenParticipants();
      if (chosen.length === 0) { $("status").textContent = "회의 참여자를 1명 이상 골라 주세요."; return; }
      body = { room: true, meeting_turns: Number(store.get("turns", "4")), participants: chosen };
    } else {
      body = { room: true, target: $("room-target").value };
    }
    if (await send($("room-input"), body)) syncRoom();
  });

  window.addEventListener("load", () => {
    paintParticipants();
    if (store.get("token", "") && cfg.RELAY_URL) showApp();
    else { $("login").hidden = false; startGoogle(); }
  });
})();

(() => {
  const cfg = window.AI_OFFICE_CONFIG || {};
  const RELAY_URL = (cfg.RELAY_URL || "").replace(/\/+$/, "");
  const GOOGLE_CLIENT_ID = cfg.GOOGLE_CLIENT_ID || "";

  const STORAGE_TOKEN = "ai_office_session_token";
  const STORAGE_EMAIL = "ai_office_session_email";
  const STORAGE_MODE = "ai_office_mode";
  const STORAGE_TURNS = "ai_office_turns";

  let sessionToken = sessionStorage.getItem(STORAGE_TOKEN) || "";
  let sessionEmail = sessionStorage.getItem(STORAGE_EMAIL) || "";
  let currentMode = sessionStorage.getItem(STORAGE_MODE) || "single";
  let selectedTurns = parseInt(sessionStorage.getItem(STORAGE_TURNS) || "4", 10);
  if (![4, 6, 8].includes(selectedTurns)) selectedTurns = 4;

  let hiddenBefore = null;
  let briefingTimer = null;
  let roomTimer = null;

  const $ = (id) => document.getElementById(id);

  function setLoggedOut(msg = "") {
    sessionToken = "";
    sessionEmail = "";
    sessionStorage.removeItem(STORAGE_TOKEN);
    sessionStorage.removeItem(STORAGE_EMAIL);
    clearInterval(briefingTimer);
    clearInterval(roomTimer);
    $("app-shell").classList.add("hidden");
    $("login-gate").classList.remove("hidden");
    if (msg) {
      $("login-error").textContent = msg;
      $("login-error").classList.remove("hidden");
    } else {
      $("login-error").classList.add("hidden");
    }
  }

  function setLoggedIn() {
    $("login-gate").classList.add("hidden");
    $("app-shell").classList.remove("hidden");
    $("user-email").textContent = sessionEmail;
    startPolling();
    refreshAll();
  }

  async function apiFetch(path, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (sessionToken) headers["Authorization"] = `Bearer ${sessionToken}`;
    if (options.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";

    const resp = await fetch(`${RELAY_URL}${path}`, { ...options, headers });
    if (resp.status === 401) {
      setLoggedOut("세션이 만료되었습니다. 다시 로그인해 주세요.");
      throw new Error("Unauthorized");
    }
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`HTTP ${resp.status}: ${text}`);
    }
    return resp.json();
  }

  window.handleGoogleCredential = async (response) => {
    try {
      const resp = await fetch(`${RELAY_URL}/api/auth/google`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id_token: response.credential }),
      });
      if (!resp.ok) {
        const err = await resp.text();
        setLoggedOut(`로그인 실패: ${err}`);
        return;
      }
      const data = await resp.json();
      sessionToken = data.token;
      sessionEmail = data.email;
      sessionStorage.setItem(STORAGE_TOKEN, sessionToken);
      sessionStorage.setItem(STORAGE_EMAIL, sessionEmail);
      setLoggedIn();
    } catch (e) {
      setLoggedOut(`서버 연결 오류: ${e.message}`);
    }
  };

  function initGoogleButton() {
    if (!window.google || !google.accounts || !GOOGLE_CLIENT_ID || GOOGLE_CLIENT_ID.startsWith("REPLACE_")) {
      return;
    }
    google.accounts.id.initialize({
      client_id: GOOGLE_CLIENT_ID,
      callback: window.handleGoogleCredential,
    });
    google.accounts.id.renderButton($("g_id_signin"), {
      theme: "outline",
      size: "large",
      width: 280,
    });
  }

  function stripMeetingHeader(text) {
    return text.replace(/^\[자동 회의\s+\d+\/\d+\]\s*[^:\n]*:\s*\n?/, "").trim();
  }

  function renderBriefing(items) {
    const list = $("briefing-list");
    list.innerHTML = "";
    const recent = [...items].reverse().slice(0, 30);
    const toAck = [];

    for (const it of recent) {
      const div = document.createElement("div");
      div.className = "briefing-item";

      const meta = document.createElement("div");
      meta.className = "briefing-meta";
      const who = it.source === "pickle" ? "🟢 피클 AI" : "🟣 메타 뮤즈";
      const status = it.status === "done" ? "답변 완료" : "대기 중";
      meta.textContent = `${who} · ${status}`;
      div.appendChild(meta);

      const q = document.createElement("div");
      q.className = "briefing-q";
      q.textContent = stripMeetingHeader(it.message);
      div.appendChild(q);

      if (it.reply) {
        const a = document.createElement("div");
        a.className = "briefing-a";
        a.textContent = it.reply;
        div.appendChild(a);
        if (!it.acked) toAck.push(it.id);
      }

      list.appendChild(div);
    }

    if (toAck.length > 0) {
      apiFetch("/api/muse-chat/ack", {
        method: "POST",
        body: JSON.stringify({ ids: toAck }),
      }).catch(() => {});
    }
  }

  function renderRoom(items) {
    const feed = $("room-feed");
    feed.innerHTML = "";
    const visible = hiddenBefore ? items.filter((it) => it.created_at > hiddenBefore) : items;

    let hasPending = false;
    let pendingTarget = "";

    for (const it of visible) {
      const isMeeting = Boolean(it.meeting_id && it.max_turns >= 2);
      const turn = it.turn_index || 1;
      const maxTurns = it.max_turns || 1;

      if (it.status === "pending") {
        hasPending = true;
        pendingTarget = it.source === "pickle" ? "피클 AI" : "메타 뮤즈";
      }

      // 1) User or Relay prompt
      if (isMeeting && turn >= 2) {
        const pill = document.createElement("div");
        pill.className = "relay-pill";
        const targetLabel = it.source === "pickle" ? "피클 AI" : "메타 뮤즈";
        pill.textContent = `🤝 회의 ${turn}/${maxTurns} · ${targetLabel}에게 전달 중`;
        feed.appendChild(pill);
      } else {
        const row = document.createElement("div");
        row.className = "msg-row me";
        const col = document.createElement("div");
        col.className = "bubble-col";
        if (isMeeting) {
          const badge = document.createElement("div");
          badge.className = "sender-row";
          badge.style.justifyContent = "flex-end";
          badge.innerHTML = `<span class="turn-badge">회의 ${turn}/${maxTurns}</span><span>BK</span>`;
          col.appendChild(badge);
        }
        const b = document.createElement("div");
        b.className = "bubble me";
        b.textContent = isMeeting ? stripMeetingHeader(it.message) : it.message;
        col.appendChild(b);
        row.appendChild(col);
        feed.appendChild(row);
      }

      // 2) AI reply if done
      if (it.status === "done" && it.reply) {
        const isPickle = it.source === "pickle";
        const row = document.createElement("div");
        row.className = "msg-row ai";

        const av = document.createElement("div");
        av.className = `avatar ${isPickle ? "pickle" : "muse"}`;
        av.textContent = isPickle ? "ㄹ" : "M";
        row.appendChild(av);

        const col = document.createElement("div");
        col.className = "bubble-col";

        const srow = document.createElement("div");
        srow.className = "sender-row";
        srow.textContent = isPickle ? "피클 AI" : "메타 뮤즈";
        if (isMeeting) {
          const tb = document.createElement("span");
          tb.className = "turn-badge";
          tb.textContent = `회의 ${turn}/${maxTurns}`;
          srow.appendChild(tb);
        }
        col.appendChild(srow);

        const b = document.createElement("div");
        b.className = `bubble ${isPickle ? "pickle" : "muse"}`;
        b.textContent = it.reply;
        col.appendChild(b);

        row.appendChild(col);
        feed.appendChild(row);
      }
    }

    $("room-status").textContent = hasPending
      ? `⏳ ${pendingTarget}의 다음 답변을 기다려요...`
      : "28초마다 자동 동기화 · 대기 없음";
    feed.scrollTop = feed.scrollHeight;
  }

  async function refreshAll() {
    if (!sessionToken) return;
    try {
      const data = await apiFetch("/api/agent-chat/feed");
      const items = data.items || [];
      renderBriefing(items);
      renderRoom(items);
    } catch (_) {}
  }

  function startPolling() {
    clearInterval(briefingTimer);
    clearInterval(roomTimer);
    briefingTimer = setInterval(refreshAll, 25000);
    roomTimer = setInterval(refreshAll, 28000);
  }

  function updateComposerUI() {
    const isMeeting = currentMode === "meeting";
    $("mode-single").classList.toggle("active", !isMeeting);
    $("mode-meeting").classList.toggle("active", isMeeting);
    $("turn-pills").classList.toggle("hidden", !isMeeting);

    document.querySelectorAll(".turn-pill").forEach((btn) => {
      btn.classList.toggle("active", parseInt(btn.dataset.turns, 10) === selectedTurns);
    });

    if (isMeeting) {
      $("meeting-guide").textContent = `자동 회의 모드 (${selectedTurns}턴): 뮤즈 → 피클 번갈아 ${selectedTurns}턴까지 진행 후 자동 종료됩니다.`;
      $("room-input").placeholder = `자동 회의(${selectedTurns}턴) 주제를 입력하세요...`;
    } else {
      $("meeting-guide").textContent = "1회 질문 모드: 메타 뮤즈에게 1회 질문합니다.";
      $("room-input").placeholder = "메타 뮤즈에게 1회 질문을 입력하세요...";
    }

    sessionStorage.setItem(STORAGE_MODE, currentMode);
    sessionStorage.setItem(STORAGE_TURNS, String(selectedTurns));
  }

  // Event bindings
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      tab.classList.add("active");
      $(`tab-${tab.dataset.tab}`).classList.add("active");
    });
  });

  $("btn-logout").addEventListener("click", () => setLoggedOut());
  $("btn-refresh-briefing").addEventListener("click", refreshAll);

  $("btn-direct-send").addEventListener("click", async () => {
    const msg = $("direct-input").value.trim();
    if (!msg) return;
    const source = document.querySelector('input[name="direct-target"]:checked').value;
    $("btn-direct-send").disabled = true;
    $("direct-status").textContent = "전송 중...";
    try {
      await apiFetch("/api/muse-chat/send", {
        method: "POST",
        body: JSON.stringify({ message: msg, source, meeting_turns: 1 }),
      });
      $("direct-input").value = "";
      $("direct-status").textContent = "전송 완료";
      await refreshAll();
    } catch (e) {
      $("direct-status").textContent = `오류: ${e.message}`;
    } finally {
      $("btn-direct-send").disabled = false;
    }
  });

  $("mode-single").addEventListener("click", () => { currentMode = "single"; updateComposerUI(); });
  $("mode-meeting").addEventListener("click", () => { currentMode = "meeting"; updateComposerUI(); });
  document.querySelectorAll(".turn-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedTurns = parseInt(btn.dataset.turns, 10);
      updateComposerUI();
    });
  });

  $("btn-room-send").addEventListener("click", async () => {
    const msg = $("room-input").value.trim();
    if (!msg) return;
    const turns = currentMode === "meeting" ? selectedTurns : 1;
    $("btn-room-send").disabled = true;
    try {
      await apiFetch("/api/muse-chat/send", {
        method: "POST",
        body: JSON.stringify({ message: msg, source: currentMode === "meeting" ? "agent-room" : "web", meeting_turns: turns }),
      });
      $("room-input").value = "";
      await refreshAll();
    } finally {
      $("btn-room-send").disabled = false;
    }
  });

  $("btn-room-clear").addEventListener("click", () => {
    hiddenBefore = new Date().toISOString();
    $("btn-room-restore").classList.remove("hidden");
    refreshAll();
  });

  $("btn-room-restore").addEventListener("click", () => {
    hiddenBefore = null;
    $("btn-room-restore").classList.add("hidden");
    refreshAll();
  });

  updateComposerUI();
  window.addEventListener("load", () => {
    initGoogleButton();
    if (sessionToken) setLoggedIn();
  });
})();

// 계란이의 모험 — Google 로그인, 계정 기록 동기화(Firestore), 관리자 확인
// Firebase 프로젝트 egggame-eunyool. 아래 웹 설정값은 원래 공개되는 값이고, 데이터 보호는 firestore.rules가 맡는다.
// Firebase SDK는 로그인할 때(또는 전에 로그인했던 기기에서)만 내려받는다. 로그인 버튼에 손을 대면 미리 받기 시작한다.
window.Account = (() => {
  'use strict';

  const S = window.STORY;
  const M = window.META;
  const Store = window.Store;
  const UI = window.UI;
  const Sound = window.Sound;
  const $ = (id) => document.getElementById(id);
  const esc = UI.esc;

  const SDK = 'https://www.gstatic.com/firebasejs/10.12.2';
  const CONFIG = {
    apiKey: 'AIzaSyBimoVJqLWAE8o_QkvV-vmI0_ns17qwq5A',
    authDomain: 'egggame-eunyool.firebaseapp.com',
    projectId: 'egggame-eunyool',
    storageBucket: 'egggame-eunyool.firebasestorage.app',
    messagingSenderId: '116251064951',
    appId: '1:116251064951:web:d6c689bc33d9e85015e472',
  };
  const LAST_UID = 'egg2:uid'; // 이 기기에서 마지막으로 로그인한 계정 (다음 방문에 바로 그 기록을 보여 준다)
  // 마지막 로그인이 관리자 계정이었는지. 다음 방문에 Firebase를 불러오는 동안에도 관리자 화면(운영진 계란 등)을 바로 보여 준다.
  // 관리자 확인은 원래 화면에서만 하는 것이라(isAdmin), 로그인 확인이 끝나면 다시 정확히 맞춘다.
  const ADMIN_UID = 'egg2:admin-uid';
  // 마지막 로그인 계정의 이름과 프로필 사진 주소. 이 기기에만 두고, 다음 방문에 로그인 확인이 끝나기 전에도 계정 칸을 바로 그린다.
  const WHO = 'egg2:who';
  const RUN_LIMIT = 40000; // firestore.rules의 run 길이 제한과 같다
  const SCENE_LIMIT = 60; // firestore.rules의 scenes 개수 제한과 같다
  const SYNC_TEXT = { saving: '저장 중…', saved: '계정에 저장됨', error: '저장 실패 · 잠시 뒤 다시 시도해요' };

  let fb = null;
  let loading = null;
  let user = null;
  let state = 'guest'; // guest · loading(로그인 확인 중) · signing(로그인 창이 열려 있음) · user
  let sync = '';
  let savedAt = 0;
  let ready = false; // 계정 기록을 한 번 받아 온 뒤에만 올린다
  let greet = false; // 직접 로그인 버튼을 눌렀을 때만 인사한다
  let timer = 0;

  const remember = (key) => ({
    get() { try { return localStorage.getItem(key); } catch (e) { return null; } },
    set(v) { try { if (v) localStorage.setItem(key, v); else localStorage.removeItem(key); } catch (e) { /* 저장 불가 */ } },
  });
  const lastUid = remember(LAST_UID);
  const adminUid = remember(ADMIN_UID);
  const whoStore = remember(WHO);
  const cachedWho = (uid) => {
    try {
      const w = JSON.parse(whoStore.get() || 'null');
      return w && w.uid === uid ? w : null;
    } catch (e) { return null; }
  };
  // 관리자 뷰어 옵션 (admin.js가 아직 안 불렸을 수도 있어 저장된 값을 직접 읽는다)
  const adminOpts = () => {
    if (window.App.adminOpts) return window.App.adminOpts;
    try { return JSON.parse(localStorage.getItem('egg2:admin') || '{}') || {}; } catch (e) { return {}; }
  };
  const setAdmin = (on) => {
    window.App.adminAccount = on;
    window.App.admin = on && !adminOpts().player;
  };
  const nameOf = (u) => u.displayName || (u.email ? u.email.split('@')[0] : '플레이어');
  const photoOf = (u) => (u.photoURL && /^https:\/\//.test(u.photoURL) ? u.photoURL : '');

  // ---------- 앱 안 브라우저 ----------
  // 카카오톡·인스타그램 같은 앱 안에서 연 화면에서는 Google이 로그인을 막는다(403 disallowed_useragent).
  // 로그인 창을 열기 전에 알아보고, 브라우저에서 여는 방법을 먼저 알려 준다.
  const UA = navigator.userAgent || '';
  const IN_APP = [
    [/KAKAOTALK/i, '카카오톡'], [/Instagram/i, '인스타그램'], [/FBAN|FBAV|FB_IAB/i, '페이스북'], [/NAVER\(inapp/i, '네이버 앱'],
    [/ Line\//i, '라인'], [/DaumApps/i, '다음 앱'], [/everytimeApp/i, '에브리타임'], [/BAND\//i, '밴드'], [/Snapchat/i, '스냅챗'],
    [/; wv\)/, '이 앱'],
  ];
  const inApp = (() => { const hit = IN_APP.find(([re]) => re.test(UA)); return hit ? hit[1] : ''; })();
  const isAndroid = /Android/i.test(UA);
  const isKakao = /KAKAOTALK/i.test(UA);
  let tryHere = false; // '그래도 여기서 해 볼게요'를 고른 뒤에는 다시 묻지 않는다

  function openOutside() {
    const url = location.href.split('#')[0];
    if (isKakao) location.href = 'kakaotalk://web/openExternal?url=' + encodeURIComponent(url);
    else location.href = 'intent://' + url.replace(/^https?:\/\//, '') + '#Intent;scheme=https;action=android.intent.action.VIEW;end';
  }
  function copyLink() {
    const url = location.href.split('#')[0];
    const done = () => UI.toast('주소를 복사했어요. 브라우저 주소창에 붙여 넣어 주세요.');
    const manual = () => UI.toast(`주소를 직접 복사해 주세요: ${esc(url)}`, 6000);
    try { navigator.clipboard.writeText(url).then(done, manual); } catch (e) { manual(); }
  }
  function showInApp() {
    const canOpen = isKakao || isAndroid;
    const how = canOpen
      ? '아래 ‘브라우저로 열기’를 누르면 바로 옮겨 가요.'
      : '화면의 ··· 메뉴나 공유 버튼에서 ‘Safari로 열기’(또는 ‘브라우저에서 열기’)를 골라 주세요.';
    const body = UI.modal({
      title: '브라우저에서 로그인해 주세요',
      body: `<p>${esc(inApp)} 안에서 연 화면에서는 Google이 로그인을 막아요. Chrome이나 Safari에서 열면 로그인할 수 있어요.</p>` +
        `<p class="hint">${how} 지금 화면의 게스트 기록은 브라우저로 옮겨지지 않아요.</p>` +
        '<p><button type="button" class="link-btn" data-acc="here">그래도 여기서 로그인해 볼게요</button></p>',
      actions: canOpen
        ? [{ label: '주소 복사', run: copyLink }, { label: '브라우저로 열기', primary: true, run: openOutside }]
        : [{ label: '닫기' }, { label: '주소 복사', primary: true, run: copyLink }],
    });
    return body;
  }

  // ---------- Firebase 불러오기 ----------
  function load() {
    if (fb) return Promise.resolve(fb);
    if (!loading) {
      loading = Promise.all([import(`${SDK}/firebase-app.js`), import(`${SDK}/firebase-auth.js`), import(`${SDK}/firebase-firestore.js`)])
        .then(([appMod, A, F]) => {
          const app = appMod.initializeApp(CONFIG);
          fb = { auth: A.getAuth(app), db: F.getFirestore(app), A, F };
          A.onAuthStateChanged(fb.auth, onUser);
          A.getRedirectResult(fb.auth).catch(showError);
          return fb;
        })
        .catch((err) => {
          loading = null;
          throw err;
        });
    }
    return loading;
  }
  // 로그인 버튼에 마우스를 올리거나 누르기 시작하면 SDK를 미리 받아 둔다. 그래야 누르는 순간 로그인 창이 바로 열린다
  // (SDK를 받느라 시간이 걸리면 Safari 같은 브라우저가 로그인 창을 팝업으로 보고 막는다).
  const warm = () => { if (!inApp || tryHere) load().catch(() => {}); };

  const MESSAGES = {
    'auth/popup-closed-by-user': null,
    'auth/cancelled-popup-request': null,
    'auth/user-cancelled': null,
    'auth/unauthorized-domain': '이 주소에서는 아직 로그인을 쓸 수 없어요. eunyool10.github.io/Egggame에서 로그인해 주세요.',
    'auth/operation-not-allowed': 'Google 로그인이 아직 켜져 있지 않아요. 관리자에게 알려 주세요.',
    'auth/configuration-not-found': 'Google 로그인이 아직 켜져 있지 않아요. 관리자에게 알려 주세요.',
    'auth/network-request-failed': '인터넷 연결이 불안정해요. 잠시 뒤 다시 시도해 주세요.',
    'auth/too-many-requests': '로그인 시도가 너무 많았어요. 잠시 뒤 다시 시도해 주세요.',
    'auth/web-storage-unsupported': '이 브라우저는 쿠키·사이트 데이터를 막고 있어서 로그인할 수 없어요. 설정을 바꾸거나 다른 브라우저에서 열어 주세요.',
    'auth/user-disabled': '쓸 수 없게 된 계정이에요.',
    'auth/internal-error': '로그인하는 중에 문제가 생겼어요. 잠시 뒤 다시 시도해 주세요.',
  };
  function showError(err) {
    if (!err || !err.code) return;
    const msg = err.code in MESSAGES ? MESSAGES[err.code] : `로그인하지 못했어요. 잠시 뒤 다시 시도해 주세요. (${err.code})`;
    if (msg) UI.toast(esc(msg), 5000);
  }

  function login() {
    Sound.play('tap');
    if (inApp && !tryHere) { showInApp(); return; }
    if (fb) { openPopup(); return; } // 누른 순간 바로 연다 (await를 거치면 팝업으로 막힐 수 있다)
    setState('signing');
    load().then(() => openPopup()).catch(() => {
      setState(user ? 'user' : 'guest');
      UI.toast('로그인 기능을 불러오지 못했어요. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.', 5000);
    });
  }

  // 여기까지 await 없이 와야 Google 로그인 창이 사용자의 터치 안에서 열린다.
  async function openPopup() {
    const provider = new fb.A.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    greet = true;
    setState('signing');
    try {
      await fb.A.signInWithPopup(fb.auth, provider);
    } catch (err) {
      greet = false;
      setState(user ? 'user' : 'guest');
      if (err.code === 'auth/popup-blocked') { askPopup(); return; }
      if (err.code === 'auth/operation-not-supported-in-this-environment') {
        greet = true;
        await fb.A.signInWithRedirect(fb.auth, provider).catch(showError);
        return;
      }
      showError(err);
    }
  }
  // 브라우저가 로그인 창을 막았을 때: SDK는 이미 받아 뒀으니, 한 번 더 누르면 그 터치 안에서 바로 열린다.
  function askPopup() {
    UI.modal({
      title: '로그인 창이 막혔어요',
      body: '<p>브라우저가 Google 로그인 창을 팝업으로 보고 막았어요. 아래 버튼을 누르면 다시 열어요.</p>' +
        '<p class="hint">그래도 열리지 않으면 주소창 옆의 팝업 차단 표시를 눌러 이 사이트의 팝업을 허용해 주세요.</p>',
      actions: [{ label: '취소' }, { label: 'Google 로그인 창 열기', primary: true, run: openPopup }],
    });
  }

  function logout() {
    UI.confirmBox({
      title: '로그아웃할까요?',
      text: '기록은 계정에 저장돼 있어요. 로그아웃하면 이 기기에서는 게스트로 플레이해요.',
      ok: '로그아웃',
      run: async () => {
        await push();
        await fb.A.signOut(fb.auth);
        UI.toast('로그아웃했어요.');
      },
    });
  }

  // ---------- 관리자 ----------
  async function isAdmin(u) {
    if (!u.email || !u.emailVerified || !window.crypto || !window.crypto.subtle) return false;
    const bytes = new TextEncoder().encode('egggame:' + u.email.trim().toLowerCase());
    const digest = await window.crypto.subtle.digest('SHA-256', bytes);
    const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    return (M.admins || []).includes(hex);
  }

  // ---------- 로그인 상태 ----------
  async function onUser(u) {
    user = u;
    setAdmin(false);
    ready = false;
    if (!u) {
      lastUid.set(null);
      adminUid.set(null);
      whoStore.set(null);
      Store.useProfile('guest');
      // 처음부터 게스트였으면 다시 그리지 않는다 (로그인 버튼을 누르는 사이에 버튼이 바뀌면 누른 게 사라진다)
      if (state === 'guest' || state === 'signing') return;
      setState('guest');
      refresh();
      return;
    }
    lastUid.set(u.uid);
    whoStore.set(JSON.stringify({ uid: u.uid, name: nameOf(u), photo: photoOf(u) }));
    Store.useProfile(u.uid);
    setState('user');
    // adminAccount: 관리자 계정인지, admin: 지금 관리자 권한을 쓰는지 (관리자 뷰어의 '일반 플레이어로 보기'로 끌 수 있다)
    const admin = await isAdmin(u);
    setAdmin(admin);
    adminUid.set(admin ? u.uid : null);
    await pull();
    refresh();
    if (greet) {
      greet = false;
      Sound.play('friend');
      UI.toast(`<b>${esc(nameOf(u))}</b>님, 반가워요!${window.App.adminAccount ? ' 관리자 뷰어를 쓸 수 있어요.' : ''}`);
    }
  }

  // ---------- 계정 기록 ↔ 이 기기 ----------
  const clampInt = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(v) || 0)));

  function toCloud(book) {
    const endings = {};
    Object.entries(book.endings).forEach(([id, r]) => { if (S.endings[id]) endings[id] = clampInt(r && r.n, 1, 100000); });
    const scenes = Object.keys(book.scenes).filter((id) => S.scenes[id] && !S.scenes[id].branch).slice(0, SCENE_LIMIT);
    const s = book.stats;
    return {
      endings,
      scenes,
      stats: {
        plays: clampInt(s.plays, 0, 1e7),
        finished: clampInt(s.finished, 0, 1e7),
        crashes: clampInt(s.crashes, 0, 1e7),
        choices: clampInt(s.choices, 0, 1e7),
        bestTrue: s.bestTrue == null ? null : clampInt(s.bestTrue, 1, 1000),
      },
    };
  }
  function fromCloud(cb) {
    if (!cb) return null;
    const endings = {};
    // 보안 규칙은 엔딩 횟수 값을 하나하나 검사하지 않으니(firestore.rules 참고) 여기서 바로잡는다.
    Object.entries(cb.endings || {}).forEach(([id, n]) => { if (S.endings[id]) endings[id] = { n: clampInt(n, 1, 100000), first: Date.now() }; });
    const scenes = {};
    (cb.scenes || []).forEach((id) => { scenes[id] = 1; });
    return { endings, scenes, stats: cb.stats || {} };
  }
  function runJson(run) {
    if (!run || !S.scenes[run.node]) return null;
    const { hist, ...rest } = run; // 되돌리기 기록은 이 기기에만 둔다
    const text = JSON.stringify(rest);
    return text.length <= RUN_LIMIT ? text : null;
  }
  function parseRun(text) {
    try {
      const run = JSON.parse(text);
      return run && S.scenes[run.node] ? { ...run, hist: [] } : null;
    } catch (e) { return null; }
  }
  const newest = (a, b) => (!a ? b : !b ? a : (a.savedAt || 0) > (b.savedAt || 0) ? a : b);
  const hasData = (g) => Object.keys(g.book.endings).length || Object.keys(g.book.scenes).length || g.book.stats.plays || g.run;

  async function pull() {
    setSync('saving');
    try {
      const snap = await fb.F.getDoc(fb.F.doc(fb.db, 'players', user.uid));
      const cloud = snap.exists() ? snap.data() : null;
      let book = Store.merge(fromCloud(cloud && cloud.book), Store.book, 'max');
      let run = newest(Store.loadRun(), parseRun(cloud && cloud.run));
      const guest = Store.guestData();
      if (hasData(guest)) {
        book = Store.merge(book, guest.book, 'sum');
        run = run || guest.run;
        Store.moveGuestHistory(user.uid);
        Store.clearGuest();
        UI.toast('이 기기의 게스트 기록을 계정으로 옮겼어요.');
      }
      Store.replaceBook(book);
      Store.replaceRun(run);
      // 계정에 입혀 둔 계란을 이 기기 설정에도 저장한다 (다음 방문에 바로 보이게)
      if (cloud && cloud.skin && M.skins.some((k) => k.id === cloud.skin)) Store.set('skin', cloud.skin);
      ready = true;
      await push();
    } catch (err) {
      setSync('error');
      console.warn('계정 기록을 불러오지 못했어요', err);
      clearTimeout(timer);
      timer = setTimeout(() => { if (user && !ready) pull(); }, 15000);
    }
  }

  async function push() {
    if (!fb || !user || !ready) return;
    clearTimeout(timer);
    setSync('saving');
    const data = { book: toCloud(Store.book), run: runJson(Store.loadRun()), updatedAt: fb.F.serverTimestamp() };
    // 기기 설정은 계정마다 따로가 아니라서, 운영진 전용 계란은 관리자 계정에만 올린다.
    const worn = M.skins.find((k) => k.id === Store.settings.skin);
    if (worn && (!UI.staffOnly(worn) || window.App.adminAccount)) data.skin = worn.id;
    try {
      await fb.F.setDoc(fb.F.doc(fb.db, 'players', user.uid), data);
      savedAt = Date.now();
      setSync('saved');
    } catch (err) {
      setSync('error');
      console.warn('계정에 저장하지 못했어요', err);
      timer = setTimeout(push, 15000);
    }
  }
  Store.onChange(() => {
    if (!user || !ready) return;
    clearTimeout(timer);
    setSync('saving');
    timer = setTimeout(push, 1500);
  });
  window.addEventListener('pagehide', () => { if (user && ready && sync === 'saving') push(); });

  // ---------- 화면 ----------
  const G_LOGO = '<svg viewBox="0 0 48 48" aria-hidden="true">' +
    '<path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>' +
    '<path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>' +
    '<path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>' +
    '<path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>' +
    '</svg>';
  const CHEVRON = '<svg class="chev" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5 10.5 8 6 12.5"/></svg>';

  // 프로필 사진이 있으면 사진, 없거나 못 불러오면 이름 첫 글자
  function avatar(name, photo, cls = '') {
    const first = esc(Array.from(name || '?')[0] || '?');
    const img = photo ? `<img src="${esc(photo)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : '';
    return `<span class="avatar${cls ? ' ' + cls : ''}" aria-hidden="true">${first}${img}</span>`;
  }
  function clock(t) {
    const d = new Date(t);
    const h = d.getHours();
    return `${h < 12 ? '오전' : '오후'} ${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  function syncLine() {
    if (sync === 'saved' && savedAt) return `계정에 저장됨 · ${clock(savedAt)}`;
    return SYNC_TEXT[sync] || '로그인됨';
  }

  function setState(next) {
    state = next;
    render();
  }
  function setSync(next) {
    sync = next;
    render();
  }
  function render() {
    const box = $('account');
    if (!box) return;
    const live = $('accSync'); // 열려 있는 '내 계정' 창의 저장 상태
    if (live) {
      live.textContent = syncLine();
      live.dataset.sync = sync;
    }
    box.dataset.state = state;
    if (state === 'user' && user) {
      const name = nameOf(user);
      box.innerHTML = `<button type="button" class="acc-chip" data-acc="sheet" aria-haspopup="dialog" aria-label="내 계정: ${esc(name)}">` +
        avatar(name, photoOf(user)) +
        `<span class="who"><b>${esc(name)}</b>${window.App.adminAccount ? '<span class="admin-badge">관리자</span>' : ''}` +
        `<small data-sync="${esc(sync)}">${esc(SYNC_TEXT[sync] || '로그인됨')}</small></span>${CHEVRON}</button>`;
    } else if (state === 'loading') {
      // 전에 로그인했던 기기: 확인이 끝나기 전에도 그 계정의 이름과 사진을 먼저 보여 준다
      const w = cachedWho(lastUid.get());
      box.innerHTML = w
        ? `<span class="acc-chip is-wait">${avatar(w.name, w.photo)}<span class="who"><b>${esc(w.name)}</b><small>로그인 확인 중…</small></span></span>`
        : '<span class="who"><small>로그인 확인 중…</small></span>';
    } else {
      const busy = state === 'signing';
      box.innerHTML = `<button type="button" class="btn small g-btn" data-acc="login"${busy ? ' disabled' : ''}>` +
        `${G_LOGO}<span>${busy ? '로그인하는 중…' : 'Google로 로그인'}</span></button>`;
    }
  }
  // 로그인 상태가 바뀌면 지금 보고 있는 화면(타이틀·도감·옷장)을 다시 그린다.
  function refresh() {
    render();
    if (['title', 'book', 'closet'].includes(UI.current)) UI.show(UI.current);
  }

  // '내 계정' 창: 누구로 로그인했는지, 언제 저장됐는지, 로그아웃
  function openSheet() {
    if (!user) return;
    Sound.play('tap');
    const name = nameOf(user);
    const found = Object.keys(Store.book.endings).filter((id) => S.endings[id]).length;
    const total = Object.keys(S.endings).length;
    UI.modal({
      title: '내 계정',
      body: `<div class="acc-head">${avatar(name, photoOf(user), 'big')}` +
        `<span class="acc-id"><b>${esc(name)}</b>${user.email ? `<small>${esc(user.email)}</small>` : ''}</span></div>` +
        '<dl class="acc-list">' +
        `<div><dt>로그인</dt><dd>${G_LOGO}Google 계정</dd></div>` +
        (window.App.adminAccount ? '<div><dt>권한</dt><dd class="is-admin">관리자 · 관리자 뷰어와 운영진 계란을 쓸 수 있어요</dd></div>' : '') +
        `<div><dt>엔딩 도감</dt><dd>${found} / ${total}</dd></div>` +
        `<div><dt>저장</dt><dd><span id="accSync" data-sync="${esc(sync)}">${esc(syncLine())}</span>` +
        '<button type="button" class="link-btn" data-acc="save">지금 저장</button></dd></div>' +
        '</dl>' +
        '<p class="hint">엔딩 도감, 계란 옷장, 이어 하기가 이 계정에 자동으로 저장돼요. 다른 기기에서도 같은 Google 계정으로 로그인하면 이어서 할 수 있어요.</p>',
      actions: [{ label: '닫기' }, { label: '로그아웃', danger: true, run: logout }],
    });
  }

  function saveNow() {
    if (!ready) { if (user && fb) pull(); return; }
    push().then(() => { if (sync === 'saved') UI.toast('계정에 저장했어요.'); });
  }

  // 계정 칸과 '내 계정'·앱 안 브라우저 창의 버튼
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-acc]');
    if (!b || b.disabled) return;
    const act = b.dataset.acc;
    if (act === 'login') login();
    else if (act === 'sheet') openSheet();
    else if (act === 'save') saveNow();
    else if (act === 'here') { tryHere = true; UI.closeModal(); login(); }
  });
  ['pointerover', 'pointerdown', 'focusin'].forEach((type) => {
    $('account').addEventListener(type, (ev) => { if (ev.target.closest('[data-acc="login"]')) warm(); }, { passive: true });
  });

  // 전에 로그인했던 기기라면, Firebase를 불러오는 동안에도 그 계정의 기록을 먼저 보여 준다.
  const last = lastUid.get();
  if (last) {
    Store.useProfile(last);
    if (adminUid.get() === last) setAdmin(true);
    setState('loading');
    load().catch(() => setState('guest'));
  } else {
    render();
  }

  return {
    get user() { return user; },
    get signedIn() { return Boolean(user); },
    login,
    push,
    // 점검용: Firebase 불러오기, 계정에 올릴 데이터 미리 보기
    _load: load,
    _payload: () => ({ book: toCloud(Store.book), run: runJson(Store.loadRun()), skin: Store.settings.skin }),
  };
})();

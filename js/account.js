import { $, openModal, confirmModal } from './ui.js';
import {
  isLoggedIn, getSession, getDisplayName, getUserEmail,
  signIn, signUp, signOut, requestPasswordReset, updatePassword, updateDisplayName,
  syncAll, getSyncState, onAuthChange, friendlyAuthError,
} from './cloud.js';
import { putEntry, getEntry, getGuestEntries, countEntries } from './db.js';

/* =========================================================
   account chip
   ========================================================= */

export function initAccount() {
  const btn = $('#account-btn');
  if (btn) btn.addEventListener('click', openAccountModal);
  onAuthChange(renderChip);
  renderChip();
  setTimeout(maybeOpenRecovery, 60);
}

function renderChip() {
  const btn = $('#account-btn');
  const label = $('#account-label');
  if (!btn || !label) return;
  const logged = isLoggedIn();
  const state = getSyncState();
  btn.classList.toggle('signed-in', logged);
  label.textContent = logged ? (state.syncing ? '同步中…' : getDisplayName()) : '登录';
  btn.title = logged ? `${getUserEmail()} · 账号与同步` : '登录后可以把日记同步到云端';
}

function openAccountModal() {
  if (isLoggedIn()) openSignedInModal();
  else openAuthModal('login');
}

/* =========================================================
   small DOM helpers
   ========================================================= */

function makeInput({ type = 'text', placeholder = '', autocomplete = '', value = '' } = {}) {
  const input = document.createElement('input');
  input.className = 'modal-input';
  input.type = type;
  input.placeholder = placeholder;
  if (autocomplete) input.autocomplete = autocomplete;
  if (value) input.value = value;
  return input;
}

function makeField(labelText, input) {
  const label = document.createElement('label');
  label.className = 'auth-field';
  const span = document.createElement('span');
  span.textContent = labelText;
  label.append(span, input);
  return label;
}

function makeStatus() {
  const p = document.createElement('p');
  p.className = 'auth-status';
  p.setAttribute('role', 'status');
  return p;
}

function setStatus(el, text, kind = '') {
  el.className = 'auth-status' + (kind ? ' ' + kind : '');
  el.textContent = text;
}

function makeButton(text, pink = false) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn' + (pink ? ' pink' : '');
  btn.textContent = text;
  return btn;
}

function timeAgo(ts) {
  const diff = Date.now() - ts;
  if (diff < 60e3) return '刚刚';
  if (diff < 3600e3) return `${Math.floor(diff / 60e3)} 分钟前`;
  if (diff < 86400e3) return `${Math.floor(diff / 3600e3)} 小时前`;
  return `${Math.floor(diff / 86400e3)} 天前`;
}

const GUEST_NOTE = '不登录也能继续用，日记只保存在这台设备。游客和登录用户的访问都会记录一条匿名日志（时间、页面、设备信息，不含 IP），只有站长能在后台看到。';

/* =========================================================
   login / register / reset
   ========================================================= */

function openAuthModal(startMode = 'login') {
  const body = document.createElement('div');
  const modal = openModal({ title: '登录', body });
  const titleEl = modal.panel.querySelector('.modal-title');
  let mode = startMode;
  let busy = false;

  const render = () => {
    busy = false;
    titleEl.textContent = mode === 'register' ? '注册账号' : mode === 'reset' ? '找回密码' : '登录';
    body.innerHTML = '';

    const intro = document.createElement('p');
    intro.className = 'auth-intro';
    intro.textContent = mode === 'register'
      ? '注册后日记会同步到云端，换一台设备登录也能看到。'
      : mode === 'reset'
        ? '输入注册用的邮箱，我们会发一封重置密码的邮件。'
        : '登录后日记会同步到云端，换设备也能看到。';
    body.appendChild(intro);

    const email = makeInput({ type: 'email', placeholder: 'you@example.com', autocomplete: 'email' });
    const status = makeStatus();
    const submit = makeButton(mode === 'register' ? '注册' : mode === 'reset' ? '发送重置邮件' : '登录', true);
    const row = document.createElement('div');
    row.className = 'btn-row';
    row.appendChild(submit);

    const switchEl = document.createElement('div');
    switchEl.className = 'auth-switch';
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'auth-link';
    back.textContent = mode === 'login' ? '注册一个账号' : '返回登录';
    back.addEventListener('click', () => {
      mode = mode === 'login' ? 'register' : 'login';
      render();
    });
    switchEl.appendChild(back);

    if (mode === 'login') {
      const password = makeInput({ type: 'password', placeholder: '密码', autocomplete: 'current-password' });
      const forgot = document.createElement('button');
      forgot.type = 'button';
      forgot.className = 'auth-link';
      forgot.textContent = '忘记密码？';
      forgot.addEventListener('click', () => { mode = 'reset'; render(); });
      switchEl.append(document.createTextNode(' · '), forgot);

      body.append(makeField('邮箱', email), makeField('密码', password), row, status, switchEl);
      const note = document.createElement('p');
      note.className = 'auth-note';
      note.textContent = GUEST_NOTE;
      body.appendChild(note);

      const submitFn = async () => {
        if (busy) return;
        const emailValue = email.value.trim();
        const passwordValue = password.value;
        if (!emailValue || !passwordValue) {
          setStatus(status, '邮箱和密码都要填', 'error');
          return;
        }
        busy = true;
        submit.disabled = true;
        setStatus(status, '正在登录…');
        try {
          await signIn(emailValue, passwordValue);
          setStatus(status, '登录成功，正在切换账号数据…', 'ok');
          setTimeout(() => location.reload(), 450);
        } catch (err) {
          busy = false;
          submit.disabled = false;
          setStatus(status, friendlyAuthError(err), 'error');
        }
      };
      submit.addEventListener('click', submitFn);
      password.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); submitFn(); }
      });
      setTimeout(() => email.focus(), 40);
      return;
    }

    if (mode === 'register') {
      const name = makeInput({ placeholder: '昵称（可选）', autocomplete: 'nickname' });
      name.maxLength = 20;
      const password = makeInput({ type: 'password', placeholder: '至少 6 位', autocomplete: 'new-password' });

      body.append(makeField('昵称', name), makeField('邮箱', email), makeField('密码', password), row, status, switchEl);

      const hint = document.createElement('p');
      hint.className = 'auth-note';
      hint.textContent = '注册后会收到一封确认邮件，点邮件里的链接确认之后才能登录。没收到先等一会儿，不要连续点。';
      body.appendChild(hint);

      const submitFn = async () => {
        if (busy) return;
        const emailValue = email.value.trim();
        const passwordValue = password.value;
        if (!emailValue) { setStatus(status, '先填邮箱', 'error'); return; }
        if (passwordValue.length < 6) { setStatus(status, '密码至少要 6 位', 'error'); return; }
        busy = true;
        submit.disabled = true;
        setStatus(status, '正在注册…');
        try {
          const data = await signUp(emailValue, passwordValue, name.value);
          if (data && data.session) {
            setStatus(status, '注册成功，正在进入…', 'ok');
            setTimeout(() => location.reload(), 500);
            return;
          }
          if (data && data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
            busy = false;
            submit.disabled = false;
            setStatus(status, '这个邮箱可能已经注册过了，直接登录试试，或者用「忘记密码」。', 'error');
            return;
          }
          busy = false;
          submit.disabled = false;
          setStatus(status, `确认邮件已发到 ${emailValue}。点邮件里的链接确认后，再回来登录。`, 'ok');
        } catch (err) {
          busy = false;
          submit.disabled = false;
          setStatus(status, friendlyAuthError(err), 'error');
        }
      };
      submit.addEventListener('click', submitFn);
      password.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); submitFn(); }
      });
      setTimeout(() => name.focus(), 40);
      return;
    }

    // reset
    body.append(makeField('邮箱', email), row, status, switchEl);
    const hint = document.createElement('p');
    hint.className = 'auth-note';
    hint.textContent = '重置邮件里的链接会打开这个网站，让你设置新密码。';
    body.appendChild(hint);

    const submitFn = async () => {
      if (busy) return;
      const emailValue = email.value.trim();
      if (!emailValue) { setStatus(status, '先填邮箱', 'error'); return; }
      busy = true;
      submit.disabled = true;
      setStatus(status, '正在发送…');
      try {
        await requestPasswordReset(emailValue);
        setStatus(status, `如果 ${emailValue} 已注册，重置邮件已经发出。点邮件里的链接设置新密码。`, 'ok');
      } catch (err) {
        setStatus(status, friendlyAuthError(err), 'error');
      } finally {
        busy = false;
        submit.disabled = false;
      }
    };
    submit.addEventListener('click', submitFn);
    email.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); submitFn(); }
    });
    setTimeout(() => email.focus(), 40);
  };

  render();
}

/* =========================================================
   signed-in modal
   ========================================================= */

function openSignedInModal() {
  const body = document.createElement('div');
  const name = getDisplayName();
  const email = getUserEmail();

  const card = document.createElement('div');
  card.className = 'profile-card';
  const avatar = document.createElement('div');
  avatar.className = 'profile-avatar';
  avatar.textContent = name.slice(0, 1).toUpperCase();
  const info = document.createElement('div');
  const nameEl = document.createElement('p');
  nameEl.className = 'profile-name';
  nameEl.textContent = name;
  const emailEl = document.createElement('p');
  emailEl.className = 'profile-email';
  emailEl.textContent = email;
  info.append(nameEl, emailEl);
  card.append(avatar, info);

  const nameInput = makeInput({ value: name });
  nameInput.maxLength = 20;
  const nameStatus = makeStatus();
  const saveName = makeButton('保存昵称');
  const nameRow = document.createElement('div');
  nameRow.className = 'btn-row';
  nameRow.appendChild(saveName);

  const divider = document.createElement('div');
  divider.className = 'auth-divider';

  const syncStatus = makeStatus();
  const syncBtn = makeButton('立即同步', true);
  const syncRow = document.createElement('div');
  syncRow.className = 'btn-row';
  syncRow.appendChild(syncBtn);

  const syncLine = document.createElement('p');
  syncLine.className = 'sync-line';

  const updateSyncLine = () => {
    const state = getSyncState();
    syncLine.classList.toggle('bad', !state.syncing && !!state.lastError);
    if (state.syncing) {
      syncLine.textContent = '正在和云端同步…';
    } else if (state.lastError) {
      syncLine.textContent = '上次同步失败：' + state.lastError;
    } else if (state.lastSyncAt) {
      syncLine.textContent = '上次同步：' + timeAgo(state.lastSyncAt);
    } else {
      syncLine.textContent = '还没有和云端同步过';
    }
  };
  updateSyncLine();
  const off = onAuthChange(() => {
    nameEl.textContent = getDisplayName();
    updateSyncLine();
  });

  const note = document.createElement('p');
  note.className = 'auth-note';
  note.textContent = '日记和照片存在你自己的云端账号里，别的账号看不到。换设备登录同一个账号就能拉回来。';

  const logout = makeButton('退出登录');
  const logoutRow = document.createElement('div');
  logoutRow.className = 'btn-row';
  logoutRow.appendChild(logout);

  body.append(
    card,
    makeField('昵称', nameInput),
    nameRow,
    nameStatus,
    divider,
    syncRow,
    syncStatus,
    syncLine,
    note,
    logoutRow,
  );

  openModal({ title: '我的账号', body, onClose: off });

  // 本机游客模式里还有日记时，提供一键复制到当前账号。
  getGuestEntries().then((guest) => {
    const usable = (guest || []).filter((entry) => entry && entry.food);
    if (!usable.length || !document.body.contains(body)) return;

    const importBox = document.createElement('div');
    importBox.style.marginTop = '16px';

    const importNote = document.createElement('p');
    importNote.className = 'auth-note';
    importNote.textContent = `这台设备的游客模式里还有 ${usable.length} 条日记。可以复制到这个账号（不会删除游客原数据）。`;

    const importBtn = makeButton('复制到当前账号');
    const importRow = document.createElement('div');
    importRow.className = 'btn-row';
    importRow.appendChild(importBtn);
    const importStatus = makeStatus();

    importBox.append(importNote, importRow, importStatus);
    body.insertBefore(importBox, logoutRow);

    importBtn.addEventListener('click', async () => {
      importBtn.disabled = true;
      setStatus(importStatus, '正在复制…');
      try {
        const res = await copyGuestEntries();
        if (!res.copied) {
          setStatus(importStatus, '这些日记已经在账号里了', 'ok');
          return;
        }
        setStatus(importStatus, `复制了 ${res.copied} 条，正在上传到云端…`);
        const sync = await syncAll();
        window.dispatchEvent(new CustomEvent('mio-sync-done', { detail: sync }));
        if (sync.ok) {
          setStatus(importStatus, `导入完成：${res.copied} 条日记已上传`, 'ok');
        } else {
          setStatus(importStatus, '日记已复制到本机账号，但有部分照片没上传成功，稍后会自动重试', 'error');
        }
      } catch (err) {
        setStatus(importStatus, err.message || '导入失败，稍后再试', 'error');
      } finally {
        importBtn.disabled = false;
      }
    });
  }).catch((err) => console.warn('读取游客日记失败', err));

  saveName.addEventListener('click', async () => {
    saveName.disabled = true;
    setStatus(nameStatus, '正在保存…');
    try {
      await updateDisplayName(nameInput.value);
      nameEl.textContent = getDisplayName();
      renderChip();
      setStatus(nameStatus, '昵称保存好了', 'ok');
    } catch (err) {
      setStatus(nameStatus, err.message || '昵称没保存上', 'error');
    } finally {
      saveName.disabled = false;
    }
  });

  syncBtn.addEventListener('click', async () => {
    syncBtn.disabled = true;
    setStatus(syncStatus, '正在同步…');
    try {
      const res = await syncAll();
      if (res.ok) {
        const total = (res.pushed || 0) + (res.pulled || 0);
        setStatus(syncStatus, total ? `同步完成：上传 ${res.pushed} 条，下载 ${res.pulled} 条` : '已经是最新的啦', 'ok');
      } else {
        setStatus(syncStatus, '同步有部分失败，等会儿再试', 'error');
      }
      window.dispatchEvent(new CustomEvent('mio-sync-done', { detail: res }));
    } catch (err) {
      setStatus(syncStatus, friendlyAuthError(err), 'error');
    } finally {
      syncBtn.disabled = false;
      updateSyncLine();
    }
  });

  logout.addEventListener('click', async () => {
    const ok = await confirmModal(
      '退出后这台设备会回到游客模式；云端日记不会删除，下次登录同一个账号还能同步回来。',
      { okLabel: '退出登录' }
    );
    if (!ok) return;
    try {
      await signOut();
    } catch (err) {
      console.warn('退出登录失败', err);
    }
    location.reload();
  });
}

/* =========================================================
   password recovery
   ========================================================= */

function maybeOpenRecovery() {
  let flag = null;
  try { flag = localStorage.getItem('mio-recovery'); } catch (err) { /* ignore */ }
  if (!flag) return;
  if (!isLoggedIn()) {
    try { localStorage.removeItem('mio-recovery'); } catch (err) { /* ignore */ }
    return;
  }
  openSetPasswordModal();
}

function openSetPasswordModal() {
  const body = document.createElement('div');
  const intro = document.createElement('p');
  intro.className = 'auth-intro';
  intro.textContent = '点邮件里的链接打开了这个页面。给账号设置一个新密码吧。';

  const password = makeInput({ type: 'password', placeholder: '新密码，至少 6 位', autocomplete: 'new-password' });
  const password2 = makeInput({ type: 'password', placeholder: '再输一遍', autocomplete: 'new-password' });
  const status = makeStatus();
  const submit = makeButton('保存新密码', true);
  const row = document.createElement('div');
  row.className = 'btn-row';
  row.appendChild(submit);

  body.append(intro, makeField('新密码', password), makeField('确认新密码', password2), row, status);

  const modal = openModal({
    title: '设置新密码',
    body,
    onClose: () => {
      try { localStorage.removeItem('mio-recovery'); } catch (err) { /* ignore */ }
    },
  });

  const submitFn = async () => {
    if (password.value.length < 6) {
      setStatus(status, '密码至少要 6 位', 'error');
      return;
    }
    if (password.value !== password2.value) {
      setStatus(status, '两次输入的密码不一样', 'error');
      return;
    }
    submit.disabled = true;
    setStatus(status, '正在保存…');
    try {
      await updatePassword(password.value);
      try { localStorage.removeItem('mio-recovery'); } catch (err) { /* ignore */ }
      setStatus(status, '密码已更新，以后用新密码登录就行。', 'ok');
      setTimeout(() => modal.close(), 1200);
    } catch (err) {
      submit.disabled = false;
      setStatus(status, friendlyAuthError(err), 'error');
    }
  };

  submit.addEventListener('click', submitFn);
  password2.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); submitFn(); }
  });
  setTimeout(() => password.focus(), 60);
}

/* =========================================================
   first login: bring guest diary into the account
   ========================================================= */

export async function maybeMigrateGuestData() {
  if (!isLoggedIn()) return { imported: 0 };
  const uid = getSession().user.id;
  const flagKey = `mio-migrated-${uid}`;

  try {
    if (localStorage.getItem(flagKey)) return { imported: 0 };
  } catch (err) { /* ignore */ }

  const markDone = () => {
    try { localStorage.setItem(flagKey, '1'); } catch (err) { /* ignore */ }
  };

  let userCount = 0;
  try { userCount = await countEntries(); } catch (err) { console.warn(err); }
  if (userCount > 0) {
    markDone();
    return { imported: 0 };
  }

  let guest = [];
  try { guest = await getGuestEntries(); } catch (err) { console.warn('读取游客日记失败', err); }
  const usable = guest.filter((entry) => entry && entry.food);
  if (!usable.length) {
    markDone();
    return { imported: 0 };
  }

  const ok = await confirmModal(
    `这台设备上游客模式有 ${usable.length} 条日记。要把它们复制到当前账号吗？复制后换设备登录也能看到。`,
    { okLabel: '带入账号', cancelLabel: '不用了' }
  );

  if (ok) await copyGuestEntries();

  markDone();
  return { imported: ok ? usable.length : 0 };
}

async function copyGuestEntries() {
  const guest = await getGuestEntries();
  const usable = (guest || []).filter((entry) => entry && entry.food);
  let copied = 0;

  for (const entry of usable) {
    const existing = await getEntry(entry.id);
    if (existing) continue;

    const copy = { ...entry };
    delete copy.__legacy;
    delete copy.__brokenPhotos;
    copy.photoDirty = true;
    copy.foodPath = null;
    copy.memoryPaths = [];
    copy.watchingPath = null;
    copy.syncedAt = 0;
    copy.cloudUpdatedAt = null;
    copy.updatedAt = Date.now();
    await putEntry(copy);
    copied++;
  }

  return { total: usable.length, copied };
}

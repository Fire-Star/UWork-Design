/**
 * UWork 组织选择器（部门 / 人员多选）
 * 客户端与管理端共用：
 * - mode = 'scope'  ：按部门层级勾选部门，也可勾选部门下的成员，用作「可见范围」
 * - mode = 'people' ：只在部门层级中挑人，用作「知识库管理员」
 * 选用结果在输入框内以标签形式多选展示。
 */
(function () {
  'use strict';

  const esc = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));

  const icon = (name) => '<svg class="icon" aria-hidden="true"><use href="#i-' + name + '"/></svg>';

  function normalize(value) {
    const source = value && value.scope ? value.scope : (value || {});
    return {
      depts: Array.isArray(source.depts) ? source.depts.filter(Boolean).map(String) : [],
      users: Array.isArray(source.users) ? source.users.filter(Boolean).map(String) : []
    };
  }

  function create(options) {
    const opt = options || {};
    const compact = !!opt.compact;
    const mode = opt.mode === 'people' ? 'people' : 'scope';
    const departments = opt.departments || [];
    const users = opt.users || [];
    const locked = (opt.lockedUsers || []).map((item) => (typeof item === 'string' ? { id: item } : item));
    const lockedIds = locked.map((item) => item.id);

    const value = normalize(opt.value);
    lockedIds.forEach((id) => { if (value.users.indexOf(id) < 0) value.users.push(id); });

    const expanded = new Set(opt.expanded || departments.filter((dep) => !dep.parent).map((dep) => dep.id));
    let query = '';
    let panelOpen = false;
    let busy = false;

    const el = document.createElement('div');
    el.className = 'org-picker' + (compact ? ' is-compact' : '') + (mode === 'people' ? ' is-people' : '');

    /* ---------------------------- 数据工具 ---------------------------- */
    const deptById = (id) => departments.find((dep) => dep.id === id) || null;
    const userById = (id) => users.find((user) => user.id === id) || null;
    const lockedOf = (id) => locked.find((item) => item.id === id) || null;
    const childDepts = (parentId) => departments.filter((dep) => (dep.parent || null) === (parentId || null));

    function userLabel(id) {
      const user = userById(id);
      if (user) return user.name;
      const lock = lockedOf(id);
      return (lock && lock.label) || id;
    }

    function candidateUsers() {
      let list = users.slice();
      if (typeof opt.filterUsers === 'function') {
        const allowed = opt.filterUsers();
        if (Array.isArray(allowed)) {
          const ids = new Set(allowed.map((user) => user.id));
          list = list.filter((user) => ids.has(user.id));
        }
      }
      lockedIds.forEach((id) => {
        if (list.some((user) => user.id === id)) return;
        const user = userById(id);
        if (user) list.push(user);
      });
      return list;
    }

    function emit() {
      if (typeof opt.onChange === 'function') opt.onChange(normalize(value), api);
    }

    function countSelected() {
      return (mode === 'scope' ? value.depts.length : 0) + value.users.length;
    }

    /* ---------------------------- 渲染 ---------------------------- */
    function chipsHtml() {
      const chips = [];
      if (mode === 'scope') {
        value.depts.forEach((id) => {
          const dep = deptById(id);
          chips.push('<span class="org-chip is-dept">' + icon('building') +
            '<b>' + esc(dep ? dep.name : id) + '</b>' +
            '<button type="button" data-org-remove-dept="' + esc(id) + '" aria-label="移除部门">' + icon('x') + '</button>' +
          '</span>');
        });
      }
      value.users.forEach((id) => {
        const isLocked = lockedIds.indexOf(id) >= 0;
        chips.push('<span class="org-chip is-user' + (isLocked ? ' is-locked' : '') + '">' + icon('user') +
          '<b>' + esc(userLabel(id)) + '</b>' +
          (isLocked
            ? '<i class="org-chip-tag">固定</i>'
            : '<button type="button" data-org-remove-user="' + esc(id) + '" aria-label="移除人员">' + icon('x') + '</button>') +
        '</span>');
      });
      if (!chips.length) return '<span class="org-placeholder">' + esc(opt.placeholder || '未选择') + '</span>';
      return chips.join('');
    }

    const searchActive = () => query.trim().length > 0;
    const lower = (text) => String(text || '').toLowerCase();
    const q = () => query.trim().toLowerCase();
    const matchUser = (user) => lower(user.name).includes(q()) || lower(user.dept).includes(q()) || lower(user.position).includes(q());
    const matchDept = (dep) => lower(dep.name).includes(q());

    function deptHits(dep) {
      if (matchDept(dep)) return true;
      if (candidateUsers().some((user) => user.dept === dep.name && matchUser(user))) return true;
      return childDepts(dep.id).some(deptHits);
    }

    function userRowHtml(user, depth) {
      const isLocked = lockedIds.indexOf(user.id) >= 0;
      const meta = [user.position, user.dept].filter(Boolean).join(' · ');
      return '<label class="org-user" style="padding-left:' + (8 + depth * 16) + 'px">' +
        '<input type="checkbox" data-org-user="' + esc(user.id) + '"' + (value.users.indexOf(user.id) >= 0 ? ' checked' : '') +
          (isLocked ? ' disabled' : '') + '>' +
        '<span class="org-avatar">' + esc(String(user.name || '?').slice(0, 1)) + '</span>' +
        '<span class="org-user-copy"><b>' + esc(user.name) + '</b>' + (meta ? '<small>' + esc(meta) + '</small>' : '') + '</span>' +
        (isLocked ? '<span class="org-lock">' + icon('lock') + '固定</span>' : '') +
      '</label>';
    }

    function deptHtml(dep, depth) {
      const kids = childDepts(dep.id);
      const searching = searchActive();
      const deptMatched = searching && matchDept(dep);
      let members = candidateUsers().filter((user) => user.dept === dep.name);
      if (searching) members = members.filter((user) => deptMatched || matchUser(user));
      const open = expanded.has(dep.id) || searching;
      const checked = value.depts.indexOf(dep.id) >= 0;
      const picked = members.filter((user) => value.users.indexOf(user.id) >= 0).length;
      const pad = 4 + depth * 16;
      let html = '<div class="org-dept' + (checked ? ' is-checked' : '') + '" style="padding-left:' + pad + 'px">' +
        '<button type="button" class="org-caret' + (open ? ' is-open' : '') + '" data-org-toggle="' + esc(dep.id) +
          '" aria-expanded="' + (open ? 'true' : 'false') + '" aria-label="展开或收起">' + icon('chevron-right') + '</button>';
      if (mode === 'scope') {
        html += '<label class="org-dept-main">' +
          '<input type="checkbox" data-org-dept="' + esc(dep.id) + '"' + (checked ? ' checked' : '') + '>' +
          '<span class="org-name">' + esc(dep.name) + '</span>' +
        '</label>';
      } else {
        html += '<button type="button" class="org-dept-main is-plain" data-org-toggle="' + esc(dep.id) + '">' +
          '<span class="org-name">' + esc(dep.name) + '</span></button>';
      }
      html += '<span class="org-dept-meta">' + (picked ? picked + ' / ' + members.length + ' 人' : members.length + ' 人') + '</span>' +
      '</div>';
      if (open) {
        html += '<div class="org-children">';
        kids.forEach((child) => {
          if (searching && !deptHits(child)) return;
          html += deptHtml(child, depth + 1);
        });
        members.forEach((user) => { html += userRowHtml(user, depth + 1); });
        html += '</div>';
      }
      return html;
    }

    function treeHtml() {
      const searching = searchActive();
      const deptNames = new Set(departments.map((dep) => dep.name));
      let html = '';
      childDepts(null).forEach((dep) => {
        if (searching && !deptHits(dep)) return;
        html += deptHtml(dep, 0);
      });
      let orphans = candidateUsers().filter((user) => !deptNames.has(user.dept));
      if (searching) orphans = orphans.filter(matchUser);
      if (orphans.length) {
        html += '<div class="org-dept is-plain" style="padding-left:4px">' +
          '<span class="org-caret is-hidden"></span><span class="org-name">其他成员</span>' +
          '<span class="org-dept-meta">' + orphans.length + ' 人</span></div>';
        orphans.forEach((user) => { html += userRowHtml(user, 1); });
      }
      if (!html) html = '<p class="org-empty">没有匹配的部门或人员</p>';
      return html;
    }

    function mount() {
      el.innerHTML =
        '<button type="button" class="org-trigger" aria-expanded="false">' +
          '<span class="org-chips"></span>' +
          icon('chevron-down') +
        '</button>' +
        '<div class="org-panel" hidden>' +
          '<div class="org-search"><label>' + icon('search') +
            '<input type="search" placeholder="' + esc(opt.searchPlaceholder || '搜索部门或人员') + '" spellcheck="false">' +
          '</label></div>' +
          '<div class="org-tree"></div>' +
          '<div class="org-foot"><span class="org-foot-count"></span>' +
            '<button type="button" class="org-clear" data-org-clear>清空</button>' +
          '</div>' +
        '</div>';
      el.querySelector('.org-trigger').addEventListener('click', () => {
        panelOpen = !panelOpen;
        paint();
        if (panelOpen) {
          const search = el.querySelector('.org-search input');
          if (search) setTimeout(() => search.focus(), 30);
        }
      });
      el.querySelector('.org-tree').addEventListener('change', (event) => {
        const deptInput = event.target.closest('input[data-org-dept]');
        if (deptInput) {
          const id = deptInput.dataset.orgDept;
          const index = value.depts.indexOf(id);
          if (deptInput.checked && index < 0) value.depts.push(id);
          else if (!deptInput.checked && index >= 0) value.depts.splice(index, 1);
          paint(true);
          return;
        }
        const userInput = event.target.closest('input[data-org-user]');
        if (userInput) {
          const id = userInput.dataset.orgUser;
          const index = value.users.indexOf(id);
          if (userInput.checked && index < 0) value.users.push(id);
          else if (!userInput.checked && index >= 0 && lockedIds.indexOf(id) < 0) value.users.splice(index, 1);
          paint(true);
        }
      });
      el.querySelector('.org-tree').addEventListener('click', (event) => {
        const toggle = event.target.closest('[data-org-toggle]');
        if (!toggle) return;
        event.preventDefault();
        const id = toggle.dataset.orgToggle;
        if (expanded.has(id)) expanded.delete(id);
        else expanded.add(id);
        paint();
      });
      el.querySelector('.org-search input').addEventListener('input', (event) => {
        query = event.target.value;
        paint();
      });
      el.querySelector('[data-org-clear]').addEventListener('click', () => {
        value.depts = [];
        value.users = value.users.filter((id) => lockedIds.indexOf(id) >= 0);
        paint(true);
      });
      el.addEventListener('click', (event) => {
        const removeDept = event.target.closest('[data-org-remove-dept]');
        if (removeDept) {
          value.depts = value.depts.filter((id) => id !== removeDept.dataset.orgRemoveDept);
          paint(true);
          return;
        }
        const removeUser = event.target.closest('[data-org-remove-user]');
        if (removeUser) {
          const id = removeUser.dataset.orgRemoveUser;
          if (lockedIds.indexOf(id) < 0) value.users = value.users.filter((item) => item !== id);
          paint(true);
        }
      });
      document.addEventListener('click', (event) => {
        if (!el.isConnected) return;
        if (!panelOpen) return;
        if (el.contains(event.target)) return;
        panelOpen = false;
        paint();
      });
      paint();
    }

    function paint(changed) {
      const trigger = el.querySelector('.org-trigger');
      const panel = el.querySelector('.org-panel');
      if (!trigger || !panel) return;
      trigger.classList.toggle('is-open', panelOpen);
      trigger.setAttribute('aria-expanded', panelOpen ? 'true' : 'false');
      el.querySelector('.org-chips').innerHTML = chipsHtml();
      panel.hidden = !panelOpen;
      if (panelOpen) {
        el.querySelector('.org-tree').innerHTML = treeHtml();
        el.querySelector('.org-foot-count').textContent = '已选 ' + countSelected() + ' 项';
      }
      if (changed) emit();
    }

    const api = {
      el: el,
      getValue: () => normalize(value),
      setValue: (next) => {
        const normalized = normalize(next);
        value.depts = normalized.depts;
        value.users = normalized.users;
        lockedIds.forEach((id) => { if (value.users.indexOf(id) < 0) value.users.push(id); });
        paint();
      },
      /** 候选人员变化（例如可见范围调整）时刷新，并剔除已不在范围内的人 */
      refresh: () => {
        if (busy) return;
        busy = true;
        let pruned = false;
        if (typeof opt.filterUsers === 'function') {
          const allowed = new Set(candidateUsers().map((user) => user.id));
          const next = value.users.filter((id) => allowed.has(id) || lockedIds.indexOf(id) >= 0);
          if (next.length !== value.users.length) { value.users = next; pruned = true; }
        }
        busy = false;
        paint(pruned);
      },
      mode: mode
    };

    mount();
    return api;
  }

  window.UWorkOrgPicker = { create: create, normalize: normalize };
})();

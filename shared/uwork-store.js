/**
 * UWork 原型共享数据层
 * - 首次加载使用 shared/uwork-data.js 的 seed
 * - 之后改动写入 localStorage，客户端与管理端同源打开时形成同一套数据闭环
 * - 所有可见性判断都通过 canSee(userLevel, itemLevel)
 */
(function () {
  const KEY = 'uwork.prototype.db.v4';

  function deepClone(value) {
    if (value === undefined) return value;
    if (typeof structuredClone === 'function') {
      try { return structuredClone(value); } catch (err) { /* fall through */ }
    }
    return JSON.parse(JSON.stringify(value));
  }

  const seed = window.UWORK_SEED || {};

  function readSaved() {
    try {
      const raw = window.localStorage.getItem(KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.meta || parsed.meta.version !== seed.meta.version) return null;
      return parsed;
    } catch (err) {
      return null;
    }
  }

  const db = readSaved() || deepClone(seed);
  Object.keys(seed).forEach((key) => {
    if (key !== 'meta' && db[key] === undefined) db[key] = deepClone(seed[key]);
  });

  /**
   * 兼容旧数据：技能从「扁平分类」升级为「目录层级」。
   * 早期 localStorage 中的技能只有 category，没有 folder，这里补上目录归属。
   */
  (function migrateSkillFolders() {
    const folders = db.skillFolders;
    if (!Array.isArray(folders) || !folders.length) return;
    const legacy = {
      '办公写作': 'sf11', '质量管理': 'sf21', '保密管理': 'sf31',
      '法务合规': 'sf32', '产品研发': 'sf41', '数据分析': 'sf5', '通用能力': 'sf6'
    };
    const ids = new Set(folders.map((folder) => folder.id));
    const byName = new Map(folders.map((folder) => [folder.name, folder]));
    (db.skills || []).forEach((skill) => {
      if (skill.folder && ids.has(skill.folder)) return;
      const mapped = legacy[skill.category];
      if (mapped && ids.has(mapped)) {
        skill.folder = mapped;
      } else {
        const match = byName.get(skill.category) || byName.get('未分类');
        skill.folder = match ? match.id : folders[0].id;
      }
      const folder = folders.find((item) => item.id === skill.folder);
      if (folder) skill.category = folder.name;
    });
  })();

  /**
   * 兼容旧数据：连接器补齐品牌色与图形标记，并一次性并入新增的预置连接器。
   * 早期 localStorage 中的连接器只有名称/分类/状态，客户端无法渲染品牌图标。
   */
  (function migrateConnectors() {
    if (!Array.isArray(db.connectors)) db.connectors = [];
    const presets = Array.isArray(seed.connectors) ? seed.connectors : [];
    const look = new Map(presets.map((item) => [item.id, item]));
    let patched = false;
    db.connectors.forEach((connector) => {
      const preset = look.get(connector.id);
      if (!connector.brand) { connector.brand = (preset && preset.brand) || '#5b7cfa'; patched = true; }
      if (!connector.mark) { connector.mark = (preset && preset.mark) || 'link'; patched = true; }
      /* 旧数据只有「已连接/未连接」，没有区分「已配置」与「已开启」：
         管理端预置的按预置值还原，用户自建或曾经开通过的视为已配置，
         这样关闭开关时只会置灰，不会退回「连接」按钮。 */
      if (typeof connector.configured !== 'boolean') {
        connector.configured = connector.status === '已连接' || !preset || preset.configured === true;
        patched = true;
      }
    });
    if (db.meta.connectorSeed !== 2) {
      const ids = new Set(db.connectors.map((connector) => connector.id));
      presets.forEach((preset) => {
        if (ids.has(preset.id)) return;
        db.connectors.push(deepClone(preset));
        ids.add(preset.id);
      });
      db.meta.connectorSeed = 2;
      patched = true;
    }
    if (patched) save();
  })();

  /**
   * 兼容旧数据：连接器从「扁平分类」升级为「分类层级」。
   * 早期 localStorage 中的连接器只有 category，没有 folder，这里补上分类归属，
   * 分类名与客户端、管理端展示保持一致（category 同步为所属分类名，便于搜索）。
   */
  (function migrateConnectorFolders() {
    const folders = db.connectorFolders;
    if (!Array.isArray(folders) || !folders.length) return;
    const legacy = {
      '即时通讯': 'cf11', '会议': 'cf12', '邮件': 'cf13',
      '协同办公': 'cf1',
      '在线文档': 'cf21', '知识库': 'cf22', '文件存储': 'cf23',
      '研发管理': 'cf31', '代码托管': 'cf32',
      '经营财务': 'cf41', '客户管理': 'cf42', '工商数据': 'cf43', '合同签署': 'cf44',
      '质量管理': 'cf51', '生产制造': 'cf52', '供应链': 'cf53',
      '数据分析': 'cf61', '表单收集': 'cf62',
      '人力资源': 'cf7', '自定义': 'cf0'
    };
    const ids = new Set(folders.map((folder) => folder.id));
    const byName = new Map(folders.map((folder) => [folder.name, folder]));
    let patched = false;
    (db.connectors || []).forEach((connector) => {
      if (connector.folder && ids.has(connector.folder)) return;
      const mapped = legacy[connector.category];
      const match = (mapped && ids.has(mapped)) ? folders.find((folder) => folder.id === mapped) : (byName.get(connector.category) || byName.get('未分类'));
      connector.folder = match ? match.id : folders[0].id;
      if (match) connector.category = match.name;
      patched = true;
    });
    if (patched) save();
  })();

  /**
   * 兼容旧数据：知识库从「所属部门 + 负责人」升级为「可见范围 + 知识库管理员」。
   * 旧的 dept 映射为可见范围中的部门，旧的 owners 映射为管理员。
   */
  (function migrateKbScope() {
    let patched = false;
    const deps = db.departments || [];
    (db.knowledgeBases || []).forEach((kb) => {
      if (!kb.scope || typeof kb.scope !== 'object') {
        const dep = deps.find((item) => item.name === kb.dept);
        kb.scope = { depts: dep ? [dep.id] : [], users: [] };
        patched = true;
      }
      if (!Array.isArray(kb.admins)) {
        if (Array.isArray(kb.owners)) kb.admins = kb.owners.slice();
        else {
          const matched = (db.users || []).find((user) => user.name === kb.owner);
          kb.admins = matched ? [matched.id] : [];
        }
        patched = true;
      }
    });
    if (patched) save();
  })();

  /**
   * 兼容旧数据：模板目录从「所属部门」升级为「可见范围 + 数据密级 + 目录管理员」。
   * 目录下模板的密级统一跟随目录，旧模板的密级按目录（或目录内最高密级）回填。
   */
  (function migrateTemplateFolders() {
    const folders = Array.isArray(db.templateFolders) ? db.templateFolders : (db.templateFolders = []);
    const templates = Array.isArray(db.templates) ? db.templates : (db.templates = []);
    const presets = Array.isArray(seed.templateFolders) ? seed.templateFolders : [];
    const presetById = new Map(presets.map((folder) => [folder.id, folder]));
    let patched = false;

    folders.forEach((folder) => {
      const preset = presetById.get(folder.id);
      if (!folder.scope || typeof folder.scope !== 'object') {
        folder.scope = preset ? deepClone(preset.scope) : { depts: [], users: [] };
        patched = true;
      }
      if (!folder.level) {
        const levelsHere = templates.filter((template) => template.folder === folder.id)
          .map((template) => template.level).filter(Boolean).sort((a, b) => String(b).localeCompare(String(a)));
        folder.level = (preset && preset.level) || levelsHere[0] || 'L2';
        patched = true;
      }
      if (!Array.isArray(folder.admins)) {
        folder.admins = preset && Array.isArray(preset.admins) ? preset.admins.slice() : [];
        patched = true;
      }
    });

    /* 仅为预置目录补齐一次演示用的可见范围 / 密级 / 管理员，避免覆盖后续手动修改 */
    if (db.meta.templateScopeSeed !== 1) {
      folders.forEach((folder) => {
        const preset = presetById.get(folder.id);
        if (!preset) return;
        folder.level = preset.level || folder.level;
        folder.scope = deepClone(preset.scope || { depts: [], users: [] });
        folder.admins = Array.isArray(preset.admins) ? preset.admins.slice() : folder.admins;
        patched = true;
      });
      db.meta.templateScopeSeed = 1;
    }

    if (patched) save();
  })();

  /**
   * 兼容旧数据：模型管理拆分为「模型供应商 + 模型列表」。
   * 旧模型只有名称 / 提供商 / 上下文 / 密级 / 状态，这里补齐供应商关联、能力、模态与发布状态；
   * 同时把菜单「模型管理」升级为目录，补充「模型供应商」「模型列表」两个二级菜单。
   */
  (function migrateModelProviders() {
    let patched = false;
    if (!Array.isArray(db.modelProviders)) { db.modelProviders = []; patched = true; }
    const toNumber = (text, fallback) => {
      const match = String(text || '').match(/([\d.]+)\s*([kKmM]?)/);
      if (!match) return fallback;
      const num = parseFloat(match[1]);
      if (isNaN(num)) return fallback;
      const unit = match[2].toLowerCase();
      return Math.round(unit === 'm' ? num * 1000000 : unit === 'k' ? num * 1000 : num);
    };
    const providers = new Map(db.modelProviders.map((provider) => [provider.id, provider]));
    (db.models || []).forEach((model) => {
      if (model.modelId === undefined) { model.modelId = model.id; patched = true; }
      if (model.providerId === undefined) { model.providerId = null; patched = true; }
      if (!providers.has(model.providerId)) model.providerId = null;
      if (!model.group) { model.group = 'default'; patched = true; }
      if (!model.type) { model.type = '文本'; patched = true; }
      if (!Array.isArray(model.capabilities)) {
        model.capabilities = ['推理'];
        patched = true;
      }
      if (!Array.isArray(model.modalities)) {
        model.modalities = ['文本'];
        patched = true;
      } else {
        if (model.modalities.indexOf('视觉') >= 0) {
          model.modalities = model.modalities.map((item) => (item === '视觉' ? '图像' : item));
          patched = true;
        }
        if (!model.modalities.length) {
          model.modalities = ['文本'];
          patched = true;
        }
      }
      if (!model.context) { model.context = '128K'; patched = true; }
      const window = toNumber(model.context, 128000);
      if (!model.contextWindow) { model.contextWindow = window; patched = true; }
      if (!model.maxInput) { model.maxInput = window; patched = true; }
      if (!model.maxOutput) { model.maxOutput = Math.min(window, 16384); patched = true; }
      if (typeof model.published !== 'boolean') {
        model.published = model.status === '启用';
        patched = true;
      }
      if (!model.level) { model.level = 'L2'; patched = true; }
      if (model.desc === undefined) { model.desc = ''; patched = true; }
    });

    /* 菜单：模型管理 -> 目录 + 两个二级菜单 */
    const menus = Array.isArray(db.menus) ? db.menus : (db.menus = []);
    const modelMenu = menus.find((menu) => menu.id === 'menu3');
    if (modelMenu && modelMenu.type !== '目录') { modelMenu.type = '目录'; patched = true; }
    if (modelMenu && modelMenu.perm !== '') { modelMenu.perm = ''; patched = true; }
    if (modelMenu && modelMenu.name === '模型管理' && !menus.some((menu) => menu.id === 'menu31')) {
      menus.push(
        { id: 'menu31', name: '模型供应商', parent: 'menu3', path: '/models/providers', type: '菜单', perm: 'model:provider', order: 1, status: '启用' },
        { id: 'menu32', name: '模型列表', parent: 'menu3', path: '/models/list', type: '菜单', perm: 'model:publish', order: 2, status: '启用' }
      );
      patched = true;
    }
    if (patched) save();
  })();

  const levels = (db.levels && db.levels.length) ? db.levels : (window.UWORK_LEVELS || []).slice();

  function save() {
    try {
      db.meta.updatedAt = new Date().toISOString().slice(0, 16).replace('T', ' ');
      window.localStorage.setItem(KEY, JSON.stringify(db));
    } catch (err) {
      /* 原型允许在 file:// 下无持久化运行 */
    }
  }

  function reset() {
    const fresh = deepClone(seed);
    Object.keys(db).forEach((key) => { delete db[key]; });
    Object.assign(db, fresh);
    save();
  }

  function level(code) {
    return levels.find((item) => item.code === code) || levels[0] || { code: 'L1', name: '公开', rank: 1, color: '#1f8f4e', bg: '#e9f7ef' };
  }

  function rank(code) {
    return level(code).rank;
  }

  function canSee(userLevel, itemLevel) {
    return rank(itemLevel) <= rank(userLevel);
  }

  function visible(items, userLevel) {
    return (items || []).filter((item) => canSee(userLevel, item.level));
  }

  /**
   * 兼容旧数据：文档模板与知识库资料引入「文件密级」后，
   * 文件密级不得低于所属目录 / 知识库的密级，低于的直接回填到容器密级。
   */
  (function migrateFileLevels() {
    let patched = false;
    (db.templateFolders || []).forEach((folder) => {
      const min = tplFolderMinLevel(folder.id);
      (db.templates || []).forEach((template) => {
        if (template.folder === folder.id && rank(template.level) < rank(min)) {
          template.level = min;
          patched = true;
        }
      });
    });
    (db.knowledgeBases || []).forEach((kb) => {
      (kb.docs || []).forEach((doc) => {
        if (rank(doc.level) < rank(kb.level)) {
          doc.level = kb.level;
          patched = true;
        }
      });
    });
    if (patched) save();
  })();

  function userByName(username) {
    if (!username) return null;
    const key = String(username).trim().toLowerCase();
    return (db.users || []).find((user) => user.username.toLowerCase() === key || user.name === username.trim()) || null;
  }

  function userById(id) {
    return (db.users || []).find((user) => user.id === id) || null;
  }

  /* ---------------------------- 智能体权限 ---------------------------- */
  function agentCatalog() {
    return (db.agents || []).filter((agent) => agent.status !== '停用');
  }

  function agentPermissions() {
    if (!db.agentPermissions || typeof db.agentPermissions !== 'object') {
      db.agentPermissions = { dept: {}, user: {} };
    }
    if (!db.agentPermissions.dept) db.agentPermissions.dept = {};
    if (!db.agentPermissions.user) db.agentPermissions.user = {};
    return db.agentPermissions;
  }

  function departmentOfUser(user) {
    if (!user) return null;
    return (db.departments || []).find((dep) => dep.name === user.dept) || null;
  }

  /* 部门授权支持向上级回溯：子部门未单独配置时继承上级部门。 */
  function deptAgentIds(deptId) {
    const perms = agentPermissions();
    let current = (db.departments || []).find((dep) => dep.id === deptId) || null;
    while (current) {
      if (Array.isArray(perms.dept[current.id])) return perms.dept[current.id].slice();
      current = current.parent ? (db.departments || []).find((dep) => dep.id === current.parent) : null;
    }
    return null;
  }

  function userAgentOverride(userId) {
    const perms = agentPermissions();
    const item = perms.user[userId];
    return item && item.mode === 'custom' && Array.isArray(item.agents) ? item.agents.slice() : null;
  }

  /* 个人单独授权优先于部门授权；都没有配置时默认全部智能体可用。 */
  function agentsForUser(user) {
    const all = agentCatalog();
    if (!user) return all;
    const override = userAgentOverride(user.id);
    if (override) return all.filter((agent) => override.includes(agent.id));
    const dep = departmentOfUser(user);
    const ids = dep ? deptAgentIds(dep.id) : null;
    if (!ids) return all;
    return all.filter((agent) => ids.includes(agent.id));
  }

  function foldersOf(collection, parent) {
    return (collection || []).filter((folder) => (folder.parent || null) === (parent || null));
  }

  function folderTrail(collection, id) {
    const map = new Map((collection || []).map((folder) => [folder.id, folder]));
    const trail = [];
    let current = map.get(id);
    while (current) {
      trail.unshift(current);
      current = current.parent ? map.get(current.parent) : null;
    }
    return trail;
  }

  function descendants(collection, id) {
    const out = [];
    const walk = (parentId) => {
      (collection || []).filter((folder) => folder.parent === parentId).forEach((folder) => {
        out.push(folder);
        walk(folder.id);
      });
    };
    walk(id);
    return out;
  }

  let seq = 0;
  function uid(prefix) {
    seq += 1;
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' + seq;
  }

  function extOf(name) {
    const match = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/);
    return match ? match[1] : 'file';
  }

  /* ---------------------------- 知识库可见范围 / 管理员 ---------------------------- */
  function deptById(id) {
    return (db.departments || []).find((dep) => dep.id === id) || null;
  }

  function deptName(id) {
    const dep = deptById(id);
    return dep ? dep.name : '';
  }

  function deptIdsWithChildren(deptId) {
    return [deptId].concat(descendants(db.departments || [], deptId).map((dep) => dep.id));
  }

  /* 可见范围：{ depts: [部门id], users: [用户id] }，为空表示全公司可见 */
  function normalizeScope(source) {
    const scope = source && source.scope ? source.scope : (source || {});
    return {
      depts: Array.isArray(scope.depts) ? scope.depts.filter(Boolean) : [],
      users: Array.isArray(scope.users) ? scope.users.filter(Boolean) : []
    };
  }

  function deptUsers(deptId) {
    const names = new Set(deptIdsWithChildren(deptId).map((id) => deptName(id)).filter(Boolean));
    return (db.users || []).filter((user) => names.has(user.dept));
  }

  /* 可见范围内的人员（含部门成员与单独指定的人员）；范围为空时返回全部用户 */
  function scopeUsers(source) {
    const scope = normalizeScope(source);
    const all = (db.users || []).slice();
    if (!scope.depts.length && !scope.users.length) return all;
    const ids = new Set(scope.users);
    scope.depts.forEach((deptId) => deptUsers(deptId).forEach((user) => ids.add(user.id)));
    return all.filter((user) => ids.has(user.id));
  }

  function userDeptOf(user) {
    if (!user) return null;
    return (db.departments || []).find((dep) => dep.name === user.dept) || null;
  }

  /* 用户是否在知识库可见范围内（超级管理员始终可见） */
  function inKbScope(kb, user) {
    if (!user) return false;
    if (user.role === '超级管理员') return true;
    const scope = normalizeScope(kb);
    if (!scope.depts.length && !scope.users.length) return true;
    if (scope.users.indexOf(user.id) >= 0) return true;
    const dep = userDeptOf(user);
    if (!dep) return false;
    return scope.depts.some((deptId) => deptIdsWithChildren(deptId).indexOf(dep.id) >= 0);
  }

  function kbAdminIds(kb) {
    if (!kb) return [];
    if (Array.isArray(kb.admins)) return kb.admins.filter(Boolean);
    return Array.isArray(kb.owners) ? kb.owners.filter(Boolean) : [];
  }

  function namesOfUserIds(ids) {
    return (ids || []).map((id) => {
      const user = (db.users || []).find((item) => item.id === id);
      return user ? user.name : '';
    }).filter(Boolean);
  }

  function kbAdminNames(kb) {
    return namesOfUserIds(kbAdminIds(kb));
  }

  /* 知识库管理员文案：未指定管理员时由超级管理员统一管理 */
  function kbAdminLabel(kb) {
    const names = kbAdminNames(kb);
    return names.length ? names.join('、') : '超级管理员';
  }

  function kbScopeLabel(kb) {
    const scope = normalizeScope(kb);
    if (!scope.depts.length && !scope.users.length) return '全公司';
    return scope.depts.map((id) => deptName(id)).filter(Boolean)
      .concat(namesOfUserIds(scope.users))
      .join('、');
  }

  /* 是否可管理：超级管理员 > 创建者 > 知识库管理员 */
  function canManageKb(kb, user) {
    if (!kb || !user) return false;
    if (user.role === '超级管理员') return true;
    if (kb.mine) return true;
    return kbAdminIds(kb).indexOf(user.id) >= 0;
  }

  /* ---------------------------- 文档模板目录：可见范围 / 密级 / 管理员 ---------------------------- */
  function tplFolderOf(template) {
    if (!template) return null;
    return (db.templateFolders || []).find((folder) => folder.id === template.folder) || null;
  }

  /* 模板目录要求的密级下限：目录自身与所有上级目录中最高的密级 */
  function tplFolderMinLevel(folderId) {
    const trail = folderTrail(db.templateFolders || [], folderId);
    if (!trail.length) return 'L2';
    return trail.reduce((code, node) => (rank(node.level) > rank(code) ? (node.level || 'L2') : code), trail[0].level || 'L2');
  }

  /* 模板的文件密级：以模板自身密级为准，但不得低于所属目录的密级下限 */
  function tplLevel(template) {
    if (!template) return 'L2';
    const folder = tplFolderOf(template);
    const min = folder ? tplFolderMinLevel(folder.id) : 'L2';
    return rank(template.level) >= rank(min) ? (template.level || min) : min;
  }

  /* 文件可选的密级：不低于容器（知识库 / 目录）密级 */
  function levelsAtLeast(minCode) {
    const minRank = rank(minCode || 'L1');
    return levels.filter((level) => level.rank >= minRank);
  }

  /* 单个目录的可见范围（超级管理员始终可见；范围为空表示全公司可见） */
  function inTplScope(folder, user) {
    if (!folder || !user) return false;
    if (user.role === '超级管理员') return true;
    const scope = normalizeScope(folder);
    if (!scope.depts.length && !scope.users.length) return true;
    if (scope.users.indexOf(user.id) >= 0) return true;
    const dep = userDeptOf(user);
    if (!dep) return false;
    return scope.depts.some((deptId) => deptIdsWithChildren(deptId).indexOf(dep.id) >= 0);
  }

  /* 目录是否可见：上级目录的可见范围与密级同样向下生效 */
  function tplFolderVisible(folder, user) {
    if (!folder || !user) return false;
    if (user.role === '超级管理员') return true;
    const trail = folderTrail(db.templateFolders || [], folder.id);
    return trail.every((node) => inTplScope(node, user) && canSee(user.level, node.level || 'L2'));
  }

  /* 模板是否可见：目录可见范围 + 目录密级，且不低于目录下限的文件密级同样生效 */
  function canSeeTemplate(template, user) {
    if (!template || !user) return false;
    const folder = tplFolderOf(template);
    if (folder && !tplFolderVisible(folder, user)) return false;
    return canSee(user.level, tplLevel(template));
  }

  /* 是否可管理模板目录：超级管理员 > 目录管理员 > 旧数据的 canEdit 标记 */
  function canManageTplFolder(folder, user) {
    if (!folder || !user) return false;
    if (user.role === '超级管理员') return true;
    const admins = Array.isArray(folder.admins) ? folder.admins : [];
    if (admins.length) return admins.indexOf(user.id) >= 0;
    return !!folder.canEdit;
  }

  /* 目录密级变化后，把低于目录下限的模板密级提升到目录密级（不降低文件自身更高的密级） */
  function syncTemplateLevels(folderId) {
    const shift = (id) => {
      const min = tplFolderMinLevel(id);
      (db.templates || []).forEach((template) => {
        if (template.folder === id && rank(template.level) < rank(min)) template.level = min;
      });
    };
    shift(folderId);
    descendants(db.templateFolders || [], folderId).forEach((child) => shift(child.id));
  }

  /* ---------------------------- 切片（智能切分结果） ---------------------------- */
  const CHUNK_SECTIONS = [
    { heading: '目的与适用范围', body: '本切片用于说明《{name}》的编制目的与适用范围，明确该文件在公司业务流程中的定位、覆盖部门与岗位，以及在智能体问答中被引用时需要遵守的密级要求。' },
    { heading: '术语与定义', body: '《{name}》对关键术语作出统一定义，保证各部门在引用同一概念时口径一致，避免因理解差异造成执行偏差，涉及外部标准的术语应标注标准号与版本。' },
    { heading: '职责分工', body: '业务部门负责《{name}》的落地执行与过程记录，质量管理部门负责监督与检查，保密办公室负责涉密内容的合规审查，知识库管理员负责文件版本与密级维护。' },
    { heading: '工作流程与要求', body: '流程按照输入、处理、输出三个阶段组织：接收任务后确认依据文件与版本，处理过程中留存过程记录，输出结果由责任岗位确认后归档进入知识库。' },
    { heading: '记录与表单', body: '《{name}》涉及的记录应采用公司统一模板，保存期限不少于三年，电子记录应与纸质记录一致，并在知识库中保留可追溯的历史版本。' },
    { heading: '检查与考核', body: '每季度组织一次执行情况检查，检查结果纳入部门质量目标考核；发现不符合项时应开具整改单，明确责任人与完成时限并跟踪闭环。' },
    { heading: '附则', body: '本文件由知识库管理员负责解释与维护，自发布之日起执行；修订时应同步更新版本号、密级与可见范围，并通知相关岗位重新查阅。' }
  ];

  function hashText(text) {
    let hash = 0;
    const value = String(text || '');
    for (let index = 0; index < value.length; index += 1) {
      hash = (hash * 31 + value.charCodeAt(index)) % 100000
    }
    return hash;
  }

  function buildChunks(doc, kb) {
    const base = String((doc && doc.name) || '知识文档').replace(/\.[^.]+$/, '');
    const seedNum = hashText(base + ((doc && doc.id) || ''));
    const count = 5 + (seedNum % 3);
    const trail = (kb && Array.isArray(kb.folders)) ? folderTrail(kb.folders, doc.folder).map((folder) => folder.name) : [];
    const path = [kb ? kb.name : '', trail.join(' / ')].filter(Boolean).join(' / ');
    const chunks = [];
    for (let index = 0; index < count; index += 1) {
      const section = CHUNK_SECTIONS[index % CHUNK_SECTIONS.length];
      chunks.push({
        id: ((doc && doc.id) || 'doc') + '-c' + (index + 1),
        index: index + 1,
        heading: section.heading,
        text: section.body.replace(/\{name\}/g, base),
        tokens: 96 + ((seedNum + index * 37) % 210),
        level: doc ? doc.level : 'L2',
        path: path
      });
    }
    return chunks;
  }

  /* 读取（必要时生成）文档切片，保证两端看到同一份切片 */
  function chunksOf(doc, kb) {
    if (!doc) return [];
    if (!Array.isArray(doc.chunks) || !doc.chunks.length) doc.chunks = buildChunks(doc, kb);
    return doc.chunks;
  }

  window.UWorkStore = {
    db,
    levels,
    save,
    reset,
    level,
    rank,
    canSee,
    visible,
    userByName,
    userById,
    agentCatalog,
    agentPermissions,
    departmentOfUser,
    deptAgentIds,
    userAgentOverride,
    agentsForUser,
    foldersOf,
    folderTrail,
    descendants,
    uid,
    extOf,
    clone: deepClone,
    /* 知识库可见范围与管理员 */
    deptById,
    deptName,
    deptIdsWithChildren,
    deptUsers,
    normalizeScope,
    scopeUsers,
    inKbScope,
    kbAdminIds,
    kbAdminNames,
    kbAdminLabel,
    kbScopeLabel,
    canManageKb,
    /* 文档模板目录可见范围 / 密级 / 管理员 */
    tplFolderOf,
    tplFolderMinLevel,
    tplLevel,
    levelsAtLeast,
    inTplScope,
    tplFolderVisible,
    canSeeTemplate,
    canManageTplFolder,
    syncTemplateLevels,
    /* 切片 */
    buildChunks,
    chunksOf
  };
})();

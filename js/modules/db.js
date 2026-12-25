/*
---ARU-LAB.SPACE---ALMATY---2026---
Local database client powered by SQL.js and IndexedDB for persistent storage of chat and vector data.
---chat.aru-lab.space---PWA---
*/
import { UI } from './ui.js';
import { SyncCore } from './sync/syncCore.js';
import { LOCAL_ONLY_SETTINGS } from './sync/syncRegistry.js';
import { ensureSyncSchema, readDirtyState } from './sync/syncSchema.js';
import { DBSchemaMethods } from './dbSchema.js';
import { DBFitMethods } from './dbFit.js';
// Never leave the device through P2P transfer; the receiver enters their own.
const TRANSFER_SECRET_SETTINGS = new Set([
    'db_password',
    'gemini_key',
    'openrouter_key',
    'custom_key',
    'tavily_key',
    'turn_credential'
]);

export const DB = {
    db: null,
    SQL: null,
    dbPath: 'aru_db_v1', // Key for IndexedDB (default)
    fileHandle: null, // Handle for File System Access API


    async init() {
        console.log("DB: Initializing...");
        this._syncReady = false;

        // Loads the SQL.js WebAssembly environment layer
        if (!window.initSqlJs) {
            console.error("SQL.js not loaded!");
            return false;
        }

        this.SQL = await window.initSqlJs({
            // Points the assembly reference to localized or CDN structures
            locateFile: file => `https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.8.0/${file}`
        });

        try {
            // Determine active DB key (allow multiple DBs)
            const activeKey = localStorage.getItem('aru_active_db') || this.dbPath;
            this.dbPath = activeKey;

            // Restores existing configuration structures from IndexedDB utilizing the requested state key
            const savedData = await localforage.getItem(this.dbPath);
            this.handleKey = `aru_handle_${this.dbPath}`;
            this.fileHandle = await localforage.getItem(this.handleKey);
            // Validate file handle: only clear if permanently invalid or denied. 
            // Do NOT clear if it just needs a user gesture ('prompt').
            if (this.fileHandle) {
                try {
                    const status = await this.fileHandle.queryPermission({ mode: 'readwrite' });
                    if (status === 'denied') {
                        console.warn('DB.init: stored file handle permission denied, clearing');
                        await localforage.removeItem(this.handleKey);
                        this.fileHandle = null;
                        const deniedMsg = window.aruState?.translations?.sync_error_file_denied || 'Database file access permission was denied';
                        if (window.app && window.app.updateSyncStatus) window.app.updateSyncStatus('error', deniedMsg);
                    } else if (status === 'prompt') {
                        console.log('DB.init: file handle exists but needs re-authorization');
                        // Exposes unresolved handle dependencies to UI layer for authorization
                        if (window.app && window.app.updateSyncStatus) window.app.updateSyncStatus('needs-auth');
                    }
                } catch (e) {
                    console.warn('DB.init: error while validating file handle', e);
                    // Suppresses critical handle purges to bypass transient DOM operational errors
                }
            }

            if (savedData) {
                console.log("DB: Found existing data. Loading... (key=", this.dbPath, ")");
                try {
                    this.db = new this.SQL.Database(new Uint8Array(savedData));

                    let canPersist = !this.fileHandle;
                    if (this.fileHandle) {
                        try { canPersist = (await this.fileHandle.queryPermission({ mode: 'readwrite' })) === 'granted'; } catch (permErr) { canPersist = false; }
                    }

                    // Self-healing forward migration: upgrades existing databases in place (folders, favorites, chapters)
                    try {
                        if (this.migrateSchema()) {
                            if (canPersist) {
                                await this.save();
                            } else {
                                console.log('DB: schema migrated in memory; file write deferred until access is authorized');
                            }
                        }
                    } catch (migErr) {
                        console.warn('DB: forward migration on load failed', migErr);
                    }

                    // Flush any pending plugin saves that were queued before DB was ready
                    try {
                        const pending = localStorage.getItem('task_plugin_pending');
                        if (pending) {
                            const parsed = JSON.parse(pending);
                            this.savePluginData('task', parsed, false);
                            if (canPersist) {
                                await this.save();
                                localStorage.removeItem('task_plugin_pending');
                                console.log('DB: flushed pending plugin data for task plugin');
                            } else {
                                console.log('DB: pending plugin data applied in memory; file write deferred until access is authorized');
                            }
                        }
                    } catch (e) {
                        console.warn('DB: failed to flush pending plugin data', e);
                    }

                    // Notify other modules that DB is initialized
                    try { window.dispatchEvent(new CustomEvent('aru-db-initialized', { detail: { status: 'loaded' } })); } catch (e) {}

                    return 'loaded';
                } catch (sqlErr) {
                    console.error("DB: Corrupt database detected", sqlErr);
                    // Secures a localized snapshot backup of the compromised database architecture
                    await localforage.setItem(this.dbPath + '_corrupt_backup', savedData);
                    const t = window.aruState?.translations || {};
                    await UI.alert(t.alert_corrupt_db_backup || "Attention: Database is corrupt. A backup has been created (corrupt_backup) and a new database will be initialized.");

                    try { window.dispatchEvent(new CustomEvent('aru-db-initialized', { detail: { status: 'empty' } })); } catch (e) {}
                    return 'empty';
                }
            } else {
                console.log("DB: No data found for key", this.dbPath, ". Waiting for creation.");
                try { window.dispatchEvent(new CustomEvent('aru-db-initialized', { detail: { status: 'empty' } })); } catch (e) {}
                return 'empty';
            }
        } catch (e) {
            console.error("DB: Init failed", e);
            return 'error';
        }
    },

    async createDB(passwordHash) {
        console.log("DB: Creating new database...");
        this._syncReady = false;
        this.fileHandle = null;
        if (!this.SQL) {
            console.log("DB: SQL not ready, re-initializing...");
            await this.init();
        }
        if (this.db) {
            try { this.db.close(); } catch (_) {}
        }
        this.db = new this.SQL.Database();
        this.initSchema();
        this.migrateSchema();
        // Persists root database settings utilizing UPSERT operations to bypass schema collisions
        this.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", ['db_password', passwordHash], false);
        this.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", ['rules', '0'], false);
        await this.save();
        try { window.dispatchEvent(new CustomEvent('aru-db-initialized', { detail: { status: 'loaded' } })); } catch (e) {}
        return true;
    },

    /**
     * Create DB with explicit key (optional). If dbKey provided, set active DB to it.
     */
    async createDBWithKey(passwordHash, dbKey) {
        try { window.SyncEngine?.stop?.(); } catch (_) {}
        try { window.RemoteStorage?.lock?.(); } catch (_) {}
        this.fileHandle = null;
        if (dbKey) {
            this.dbPath = dbKey;
            localStorage.setItem('aru_active_db', dbKey);
        } else {
            if (!this.dbPath || this.dbPath === 'aru_db_v1') this.dbPath = 'aru_db_' + Date.now();
            localStorage.setItem('aru_active_db', this.dbPath);
        }
        this.handleKey = `aru_handle_${this.dbPath}`;
        return await this.createDB(passwordHash);
    },

    ...DBSchemaMethods,

    // --- Personality State Helpers ---
    getPersonalityState(key = 'global') {
        try {
            const rows = this.query("SELECT * FROM personality_state WHERE key = ? LIMIT 1", [key]);
            if (rows && rows.length > 0) {
                const r = rows[0];
                return { mood: parseInt(r.mood), sarcasm: parseInt(r.sarcasm), humor: parseInt(r.humor), affinity: parseInt(r.affinity || 0), updated_at: r.updated_at };
            }
            return null;
        } catch (e) {
            console.error('DB.getPersonalityState failed', e);
            return null;
        }
    },

    savePersonalityState(key = 'global', { mood = 50, sarcasm = 0, humor = 50, affinity = 0 } = {}) {
        try {
            const existing = this.query("SELECT id FROM personality_state WHERE key = ?", [key]);
            if (existing && existing.length > 0) {
                this.run("UPDATE personality_state SET mood = ?, sarcasm = ?, humor = ?, affinity = ?, updated_at = CURRENT_TIMESTAMP WHERE key = ?", [mood, sarcasm, humor, affinity, key]);
            } else {
                this.run("INSERT INTO personality_state (key, mood, sarcasm, humor, affinity) VALUES (?, ?, ?, ?, ?)", [key, mood, sarcasm, humor, affinity]);
            }
        } catch (e) {
            console.error('DB.savePersonalityState failed', e);
        }
    },

    // --- Core Operations ---

    run(sql, params = [], autoSave = true) {
        if (!this.db) return;
        // Stamp the hybrid logical clock before every write so triggers can
        // label the changed rows without calling back into JS.
        if (this._syncReady) {
            const head = sql.trimStart().slice(0, 6).toUpperCase();
            if (head.startsWith('INSERT') || head.startsWith('UPDATE') || head.startsWith('DELETE') || head.startsWith('REPLACE')) {
                try {
                    this.db.run('UPDATE _sync_ctx SET hlc = ?, device = ? WHERE id = 1', [SyncCore.nextRev(), SyncCore.deviceId()]);
                } catch (e) { /* sync schema is optional */ }
            }
        }
        this.db.run(sql, params);
        // Auto-save on modification (except selects)
        if (autoSave && !sql.trim().toUpperCase().startsWith("SELECT")) {
            this.save();
        }
    },

    exec(sql) {
        if (!this.db) return [];
        return this.db.exec(sql);
    },

    // Simplified Query Helper: returns array of objects
    query(sql, params = []) {
        if (!this.db) return [];
        const stmt = this.db.prepare(sql);
        try {
            stmt.bind(params);
            const results = [];
            while (stmt.step()) {
                results.push(stmt.getAsObject());
            }
            return results;
        } finally {
            stmt.free();
        }
    },

    savePluginData(pluginId, data, autoSave = true) {
        try {
            const content = JSON.stringify(data);
            const existing = this.query("SELECT id FROM modules_data WHERE type = 'plugin' AND name = ?", [pluginId]);
            if (existing && existing.length > 0) {
                this.run("UPDATE modules_data SET content = ?, created_at = CURRENT_TIMESTAMP WHERE type = 'plugin' AND name = ?", [content, pluginId], autoSave);
            } else {
                this.run("INSERT INTO modules_data (type, name, content) VALUES ('plugin', ?, ?)", [pluginId, content], autoSave);
            }
            return true;
        } catch (e) {
            console.error(`DB.savePluginData failed for ${pluginId}`, e);
            return false;
        }
    },

    getPluginData(pluginId) {
        try {
            const rows = this.query("SELECT content FROM modules_data WHERE type = 'plugin' AND name = ? LIMIT 1", [pluginId]);
            if (rows && rows.length > 0) {
                return JSON.parse(rows[0].content);
            }
            return null;
        } catch (e) {
            console.error(`DB.getPluginData failed for ${pluginId}`, e);
            return null;
        }
    },

    // --- Aru Skills: skill library, projects, relay pipelines and run history ---
    // FK constraints are not enforced by sql.js, so deletions cascade manually.

    _skillTableFields: {
        skills: ['title', 'system_prompt', 'llm_type', 'api_key', 'base_url', 'model_name', 'temperature', 'input_limit', 'max_output', 'role'],
        skill_projects: ['title', 'context_limit'],
        skill_project_items: ['kind', 'name', 'content'],
        skill_pipeline_steps: ['skill_id', 'sort_order', 'enabled', 'is_final', 'role', 'parallel_with_prev', 'pause_after', 'max_revisions', 'input_mode'],
        skill_runs: ['input_text', 'status'],
        skill_run_steps: ['step_id', 'step_order', 'skill_id', 'skill_title', 'provider', 'model', 'input_text', 'output_text', 'status', 'error', 'tokens_est', 'truncated', 'stage_index', 'role', 'iteration', 'duration_ms', 'verdict', 'edited_by_user'],
        skill_artifacts: ['project_id', 'run_id', 'title', 'type', 'code', 'version', 'step_title'],
        skill_project_messages: ['project_id', 'kind', 'content', 'meta'],
    },

    _lastInsertId(fallbackTable) {
        const res = this.exec("SELECT last_insert_rowid() as id");
        let id = (res && res[0] && res[0].values && res[0].values[0]) ? res[0].values[0][0] : null;
        if (id === null || id === 0) {
            const fallback = this.query(`SELECT id FROM ${fallbackTable} ORDER BY id DESC LIMIT 1`);
            id = fallback.length > 0 ? fallback[0].id : null;
        }
        return id;
    },

    // Updates only whitelisted columns; values are bound, table/columns come from fixed lists
    _skillUpdate(table, id, data) {
        const allowed = this._skillTableFields[table] || [];
        const sets = [];
        const values = [];
        for (const key of allowed) {
            if (data[key] !== undefined) {
                sets.push(`${key} = ?`);
                values.push(data[key]);
            }
        }
        if (!sets.length) return false;
        const touch = (table === 'skills' || table === 'skill_projects' || table === 'skill_runs' || table === 'skill_artifacts') ? ', updated_at = CURRENT_TIMESTAMP' : '';
        values.push(id);
        this.run(`UPDATE ${table} SET ${sets.join(', ')}${touch} WHERE id = ?`, values);
        return true;
    },

    createSkill(data) {
        const d = data || {};
        this.run(`INSERT INTO skills (title, system_prompt, llm_type, api_key, base_url, model_name, temperature, input_limit, max_output, role)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [d.title || 'Skill', d.system_prompt || '', d.llm_type || 'gemini', d.api_key || '', d.base_url || '', d.model_name || '', d.temperature ?? 0.5, d.input_limit ?? 32768, d.max_output ?? 8192, d.role || 'worker']);
        return this._lastInsertId('skills');
    },

    getSkills() {
        return this.query("SELECT * FROM skills ORDER BY title COLLATE NOCASE ASC");
    },

    getSkill(id) {
        const rows = this.query("SELECT * FROM skills WHERE id = ? LIMIT 1", [id]);
        return rows.length > 0 ? rows[0] : null;
    },

    updateSkill(id, data) { return this._skillUpdate('skills', id, data); },

    deleteSkill(id) {
        this.run("UPDATE skill_run_steps SET skill_id = NULL WHERE skill_id = ?", [id], false);
        this.run("DELETE FROM skill_pipeline_steps WHERE skill_id = ?", [id], false);
        this.run("DELETE FROM skills WHERE id = ?", [id]);
    },

    createSkillProject(title, contextLimit = 65536) {
        this.run("INSERT INTO skill_projects (title, context_limit) VALUES (?, ?)", [title || 'Project', contextLimit]);
        return this._lastInsertId('skill_projects');
    },

    getSkillProjects() {
        return this.query("SELECT * FROM skill_projects ORDER BY updated_at DESC");
    },

    getSkillProject(id) {
        const rows = this.query("SELECT * FROM skill_projects WHERE id = ? LIMIT 1", [id]);
        return rows.length > 0 ? rows[0] : null;
    },

    updateSkillProject(id, data) { return this._skillUpdate('skill_projects', id, data); },

    deleteSkillProject(id) {
        if (this.tableExists('artifact_storage')) {
            const escLike = (v) => String(v).replace(/[\\%_]/g, '\\$&');
            const uid = this.getSkillProjectUid(id);
            this.run(
                "DELETE FROM artifact_storage WHERE scope_key LIKE ? ESCAPE '\\' OR scope_key LIKE ? ESCAPE '\\'",
                [`skill:${escLike(uid)}:%`, `skill:id:${escLike(id)}:%`],
                false
            );
        }
        this.run("DELETE FROM skill_project_items WHERE project_id = ?", [id], false);
        this.run("DELETE FROM skill_pipeline_steps WHERE project_id = ?", [id], false);
        this.run("DELETE FROM skill_artifacts WHERE project_id = ?", [id], false);
        this.run("DELETE FROM skill_project_messages WHERE project_id = ?", [id], false);
        const runs = this.query("SELECT id FROM skill_runs WHERE project_id = ?", [id]);
        for (const r of runs) {
            this.run("DELETE FROM skill_run_steps WHERE run_id = ?", [r.id], false);
        }
        this.run("DELETE FROM skill_runs WHERE project_id = ?", [id], false);
        this.run("DELETE FROM skill_projects WHERE id = ?", [id]);
    },

    addSkillProjectItem(projectId, item) {
        const d = item || {};
        this.run("INSERT INTO skill_project_items (project_id, kind, name, content) VALUES (?, ?, ?, ?)",
            [projectId, d.kind || 'file', d.name || '', d.content || '']);
        return this._lastInsertId('skill_project_items');
    },

    getSkillProjectItems(projectId) {
        return this.query("SELECT * FROM skill_project_items WHERE project_id = ? ORDER BY id ASC", [projectId]);
    },

    updateSkillProjectItem(id, data) { return this._skillUpdate('skill_project_items', id, data); },

    deleteSkillProjectItem(id) {
        this.run("DELETE FROM skill_project_items WHERE id = ?", [id]);
    },

    addPipelineStep(projectId, skillId, opts = {}) {
        const o = opts || {};
        const max = this.query("SELECT MAX(sort_order) AS m FROM skill_pipeline_steps WHERE project_id = ?", [projectId]);
        const order = (max.length > 0 && max[0].m !== null) ? max[0].m + 1 : 0;
        const parallel = (order > 0 && (o.parallel_with_prev === 1 || o.parallel_with_prev === true)) ? 1 : 0;
        this.run(`INSERT INTO skill_pipeline_steps (project_id, skill_id, sort_order, enabled, is_final, role, parallel_with_prev, pause_after, max_revisions, input_mode)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
            projectId,
            skillId,
            order,
            o.enabled === 0 || o.enabled === false ? 0 : 1,
            o.is_final === 1 || o.is_final === true ? 1 : 0,
            o.role || '',
            parallel,
            o.pause_after === 1 || o.pause_after === true ? 1 : 0,
            Math.max(0, Math.min(3, parseInt(o.max_revisions, 10) || 0)),
            o.input_mode || 'auto'
        ]);
        return this._lastInsertId('skill_pipeline_steps');
    },

    getPipelineSteps(projectId) {
        return this.query(`SELECT s.*, k.title AS skill_title, k.llm_type AS skill_llm_type, k.model_name AS skill_model_name,
            k.role AS skill_role, k.input_limit AS skill_input_limit, k.max_output AS skill_max_output
            FROM skill_pipeline_steps s LEFT JOIN skills k ON k.id = s.skill_id
            WHERE s.project_id = ? ORDER BY s.sort_order ASC, s.id ASC`, [projectId]);
    },

    updatePipelineStep(id, data) {
        if (data.is_final === 1 || data.is_final === '1') {
            const rows = this.query("SELECT project_id FROM skill_pipeline_steps WHERE id = ?", [id]);
            if (rows.length > 0) {
                this.run("UPDATE skill_pipeline_steps SET is_final = 0 WHERE project_id = ? AND id != ?", [rows[0].project_id, id], false);
            }
        }
        return this._skillUpdate('skill_pipeline_steps', id, data);
    },

    deletePipelineStep(id) {
        this.run("UPDATE skill_run_steps SET step_id = NULL WHERE step_id = ?", [id], false);
        this.run("DELETE FROM skill_pipeline_steps WHERE id = ?", [id]);
    },

    // orderedIds: array of step ids in the new relay order
    setPipelineOrder(projectId, orderedIds) {
        if (!Array.isArray(orderedIds)) return;
        orderedIds.forEach((stepId, idx) => {
            if (idx === 0) {
                this.run("UPDATE skill_pipeline_steps SET sort_order = ?, parallel_with_prev = 0 WHERE id = ? AND project_id = ?", [idx, stepId, projectId], false);
            } else {
                this.run("UPDATE skill_pipeline_steps SET sort_order = ? WHERE id = ? AND project_id = ?", [idx, stepId, projectId], false);
            }
        });
        this.save();
    },

    createSkillRun(projectId, inputText) {
        this.run("INSERT INTO skill_runs (project_id, input_text, status) VALUES (?, ?, 'pending')", [projectId, inputText || '']);
        return this._lastInsertId('skill_runs');
    },

    getSkillRuns(projectId, limit = 20) {
        return this.query("SELECT * FROM skill_runs WHERE project_id = ? ORDER BY id DESC LIMIT ?", [projectId, limit]);
    },

    getSkillRun(id) {
        const rows = this.query("SELECT * FROM skill_runs WHERE id = ? LIMIT 1", [id]);
        return rows.length > 0 ? rows[0] : null;
    },

    updateSkillRun(id, data) { return this._skillUpdate('skill_runs', id, data); },

    deleteSkillRun(id) {
        if (this.tableExists('skill_artifacts')) {
            this.run("UPDATE skill_artifacts SET run_id = NULL WHERE run_id = ?", [id], false);
        }
        this.run("DELETE FROM skill_run_steps WHERE run_id = ?", [id], false);
        this.run("DELETE FROM skill_runs WHERE id = ?", [id]);
    },

    deleteAllSkillRuns(projectId) {
        if (this.tableExists('skill_artifacts')) {
            this.run("UPDATE skill_artifacts SET run_id = NULL WHERE project_id = ?", [projectId], false);
        }
        const runs = this.query("SELECT id FROM skill_runs WHERE project_id = ?", [projectId]);
        for (const r of runs) {
            this.run("DELETE FROM skill_run_steps WHERE run_id = ?", [r.id], false);
        }
        this.run("DELETE FROM skill_runs WHERE project_id = ?", [projectId]);
    },

    // Keeps only the newest `keep` runs of a project (auto-cleanup of bulky run history)
    trimSkillRuns(projectId, keep = 15) {
        const rows = this.query("SELECT id FROM skill_runs WHERE project_id = ? ORDER BY id DESC", [projectId]);
        const stale = rows.slice(keep);
        const hasArtifacts = stale.length > 0 && this.tableExists('skill_artifacts');
        for (const r of stale) {
            if (hasArtifacts) {
                this.run("UPDATE skill_artifacts SET run_id = NULL WHERE run_id = ?", [r.id], false);
            }
            this.run("DELETE FROM skill_run_steps WHERE run_id = ?", [r.id], false);
            this.run("DELETE FROM skill_runs WHERE id = ?", [r.id], false);
        }
        if (stale.length > 0) this.save();
        return stale.length;
    },

    addSkillRunStep(runId, data) {
        const d = data || {};
        this.run(`INSERT INTO skill_run_steps (run_id, step_id, step_order, skill_id, skill_title, provider, model, input_text, status, stage_index, role, iteration, duration_ms, verdict, edited_by_user)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [runId, d.step_id ?? null, d.step_order ?? 0, d.skill_id ?? null, d.skill_title || '', d.provider || '', d.model || '', d.input_text || '', d.status || 'pending',
                d.stage_index ?? 0, d.role || 'worker', d.iteration ?? 1, d.duration_ms ?? 0, d.verdict || '', d.edited_by_user ? 1 : 0]);
        return this._lastInsertId('skill_run_steps');
    },

    getSkillRunSteps(runId) {
        return this.query("SELECT * FROM skill_run_steps WHERE run_id = ? ORDER BY id ASC", [runId]);
    },

    getSkillRunStep(id) {
        const rows = this.query("SELECT * FROM skill_run_steps WHERE id = ? LIMIT 1", [id]);
        return rows.length > 0 ? rows[0] : null;
    },

    updateSkillRunStep(id, data) { return this._skillUpdate('skill_run_steps', id, data); },

    deleteSkillRunStepsFromStage(runId, stageIndex) {
        this.run("DELETE FROM skill_run_steps WHERE run_id = ? AND COALESCE(stage_index, 0) >= ?", [runId, stageIndex]);
    },

    // Artifacts produced by a relay run; titles are unique per project so a re-run
    // of the same deliverable increments version instead of piling up copies
    saveSkillArtifact(projectId, runId, title, type, code, stepTitle = '') {
        const existing = this.query("SELECT id FROM skill_artifacts WHERE project_id = ? AND title = ?", [projectId, title]);
        if (existing.length > 0) {
            if (stepTitle) {
                this.run("UPDATE skill_artifacts SET run_id = ?, type = ?, code = ?, version = COALESCE(version, 1) + 1, step_title = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    [runId ?? null, type || 'doc', code || '', stepTitle, existing[0].id]);
            } else {
                this.run("UPDATE skill_artifacts SET run_id = ?, type = ?, code = ?, version = COALESCE(version, 1) + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    [runId ?? null, type || 'doc', code || '', existing[0].id]);
            }
            return existing[0].id;
        }
        this.run("INSERT INTO skill_artifacts (project_id, run_id, title, type, code, version, step_title) VALUES (?, ?, ?, ?, ?, 1, ?)",
            [projectId, runId ?? null, title || 'Artifact', type || 'doc', code || '', stepTitle || '']);
        return this._lastInsertId('skill_artifacts');
    },

    getSkillArtifacts(projectId) {
        return this.query("SELECT * FROM skill_artifacts WHERE project_id = ? ORDER BY updated_at DESC, id DESC", [projectId]);
    },

    getSkillArtifact(id) {
        const rows = this.query("SELECT * FROM skill_artifacts WHERE id = ? LIMIT 1", [id]);
        return rows.length > 0 ? rows[0] : null;
    },

    getSkillArtifactByTitle(projectId, title) {
        const rows = this.query("SELECT * FROM skill_artifacts WHERE project_id = ? AND title = ? LIMIT 1", [projectId, title]);
        return rows.length > 0 ? rows[0] : null;
    },

    deleteSkillArtifact(id) {
        this.run("DELETE FROM skill_artifacts WHERE id = ?", [id]);
    },

    // --- Skill project chat thread ---

    // Threads are capped so a long-lived project cannot grow the sync payload without
    // bound; the oldest messages go first, the relay history itself stays in skill_runs.
    addSkillProjectMessage(projectId, kind, content, meta) {
        this.run("INSERT INTO skill_project_messages (project_id, kind, content, meta) VALUES (?, ?, ?, ?)",
            [projectId, kind || 'user', content || '', meta ? JSON.stringify(meta) : null]);
        const id = this._lastInsertId('skill_project_messages');
        const rows = this.query("SELECT id FROM skill_project_messages WHERE project_id = ? ORDER BY id ASC", [projectId]);
        if (rows.length > 300) {
            const cut = rows.slice(0, rows.length - 300).map(r => r.id);
            this.run(`DELETE FROM skill_project_messages WHERE id IN (${cut.map(() => '?').join(',')})`, cut, false);
            this.save();
        }
        return id;
    },

    getSkillProjectMessages(projectId, limit = 300) {
        return this.query("SELECT * FROM skill_project_messages WHERE project_id = ? ORDER BY id DESC LIMIT ?", [projectId, limit]).reverse();
    },

    getSkillProjectMessage(id) {
        const rows = this.query("SELECT * FROM skill_project_messages WHERE id = ? LIMIT 1", [id]);
        return rows.length > 0 ? rows[0] : null;
    },

    updateSkillProjectMessage(id, data) {
        const d = Object.assign({}, data);
        if (d.meta !== undefined && typeof d.meta !== 'string') d.meta = d.meta ? JSON.stringify(d.meta) : null;
        return this._skillUpdate('skill_project_messages', id, d);
    },

    deleteSkillProjectMessage(id) {
        this.run("DELETE FROM skill_project_messages WHERE id = ?", [id]);
    },

    clearSkillProjectMessages(projectId) {
        this.run("DELETE FROM skill_project_messages WHERE project_id = ?", [projectId]);
    },

    ...DBFitMethods,

    // --- Skills export/import helpers ---

    _skillDdl() {
        return [
            `CREATE TABLE IF NOT EXISTS skills (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, system_prompt TEXT, llm_type TEXT DEFAULT 'gemini', api_key TEXT DEFAULT '', base_url TEXT DEFAULT '', model_name TEXT DEFAULT '', temperature REAL DEFAULT 0.5, input_limit INTEGER DEFAULT 32768, max_output INTEGER DEFAULT 8192, role TEXT DEFAULT 'worker', created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
            `CREATE TABLE IF NOT EXISTS skill_projects (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, context_limit INTEGER DEFAULT 65536, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
            `CREATE TABLE IF NOT EXISTS skill_project_items (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER, kind TEXT DEFAULT 'file', name TEXT, content TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
            `CREATE TABLE IF NOT EXISTS skill_pipeline_steps (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER, skill_id INTEGER, sort_order INTEGER DEFAULT 0, enabled INTEGER DEFAULT 1, is_final INTEGER DEFAULT 0, role TEXT DEFAULT '', parallel_with_prev INTEGER DEFAULT 0, pause_after INTEGER DEFAULT 0, max_revisions INTEGER DEFAULT 0, input_mode TEXT DEFAULT 'auto', created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
            `CREATE TABLE IF NOT EXISTS skill_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER, input_text TEXT, status TEXT DEFAULT 'pending', created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
            `CREATE TABLE IF NOT EXISTS skill_run_steps (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER, step_id INTEGER, step_order INTEGER, skill_id INTEGER, skill_title TEXT, provider TEXT, model TEXT, input_text TEXT, output_text TEXT, status TEXT DEFAULT 'pending', error TEXT, tokens_est INTEGER DEFAULT 0, truncated INTEGER DEFAULT 0, stage_index INTEGER DEFAULT 0, role TEXT DEFAULT 'worker', iteration INTEGER DEFAULT 1, duration_ms INTEGER DEFAULT 0, verdict TEXT DEFAULT '', edited_by_user INTEGER DEFAULT 0, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
            `CREATE TABLE IF NOT EXISTS skill_artifacts (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER, run_id INTEGER, title TEXT, type TEXT DEFAULT 'doc', code TEXT, version INTEGER DEFAULT 1, step_title TEXT DEFAULT '', created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, UNIQUE(project_id, title))`,
            `CREATE TABLE IF NOT EXISTS skill_project_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER, kind TEXT DEFAULT 'user', content TEXT, meta TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`
        ];
    },

    // Inserts skill payload keeping original ids. `target` is this DB or a raw sql.js Database (transfer tempDb)
    _insertSkillDataRaw(target, data) {
        if (!data) return;
        const dbWrap = (target === this) ? this : {
            db: target,
            run: (sql, params = []) => target.run(sql, params),
            query: (sql, params = []) => {
                const stmt = target.prepare(sql);
                try {
                    stmt.bind(params);
                    const rows = [];
                    while (stmt.step()) rows.push(stmt.getAsObject());
                    return rows;
                } finally { stmt.free(); }
            },
            tableExists: DBSchemaMethods.tableExists
        };
        const colCache = {};
        const omitSync = ['rev', 'rev_device'];
        const insertRows = (table, rows) => {
            if (!rows || !rows.length) return;
            for (const row of rows) {
                this._insertDynamicRow(dbWrap, table, row, { omitCols: omitSync, colCache });
            }
        };
        insertRows('skills', data.skills);
        insertRows('skill_projects', data.skill_projects);
        insertRows('skill_project_items', data.skill_project_items);
        insertRows('skill_pipeline_steps', data.skill_pipeline_steps);
        insertRows('skill_runs', data.skill_runs);
        insertRows('skill_run_steps', data.skill_run_steps);
        insertRows('skill_artifacts', data.skill_artifacts);
        insertRows('skill_project_messages', data.skill_project_messages);
    },

    // Merge-mode import: re-inserts with fresh ids (reusing uid matches when present) and remaps cross-references
    _mergeSkillData(data) {
        if (!data) return;
        const num = (v) => (v === undefined || v === null) ? null : Number(v);
        const mapSkill = new Map(), mapProject = new Map(), mapStep = new Map(), mapRun = new Map(), mapArtifact = new Map();
        const hasUid = (tbl) => this.hasColumn(tbl, 'uid');
        for (const s of data.skills || []) {
            if (s.uid && hasUid('skills')) {
                const ex = this.query("SELECT id FROM skills WHERE uid = ? LIMIT 1", [s.uid]);
                if (ex.length > 0) { mapSkill.set(Number(s.id), ex[0].id); continue; }
            }
            this._insertDynamicRow(this, 'skills', s, { omitCols: ['id', 'rev', 'rev_device'] });
            mapSkill.set(Number(s.id), this._lastInsertId('skills'));
        }
        for (const p of data.skill_projects || []) {
            if (p.uid && hasUid('skill_projects')) {
                const ex = this.query("SELECT id FROM skill_projects WHERE uid = ? LIMIT 1", [p.uid]);
                if (ex.length > 0) { mapProject.set(Number(p.id), ex[0].id); continue; }
            }
            this._insertDynamicRow(this, 'skill_projects', p, { omitCols: ['id', 'rev', 'rev_device'] });
            mapProject.set(Number(p.id), this._lastInsertId('skill_projects'));
        }
        for (const it of data.skill_project_items || []) {
            const pid = mapProject.get(Number(it.project_id));
            if (pid === undefined) continue;
            if (it.uid && hasUid('skill_project_items')) {
                const ex = this.query("SELECT id FROM skill_project_items WHERE uid = ? LIMIT 1", [it.uid]);
                if (ex.length > 0) continue;
            }
            this._insertDynamicRow(this, 'skill_project_items', it, { omitCols: ['id', 'rev', 'rev_device'], overrides: { project_id: pid } });
        }
        for (const st of data.skill_pipeline_steps || []) {
            const pid = mapProject.get(Number(st.project_id));
            if (pid === undefined) continue;
            if (st.uid && hasUid('skill_pipeline_steps')) {
                const ex = this.query("SELECT id FROM skill_pipeline_steps WHERE uid = ? LIMIT 1", [st.uid]);
                if (ex.length > 0) { mapStep.set(Number(st.id), ex[0].id); continue; }
            }
            this._insertDynamicRow(this, 'skill_pipeline_steps', st, {
                omitCols: ['id', 'rev', 'rev_device'],
                overrides: { project_id: pid, skill_id: mapSkill.get(Number(st.skill_id)) ?? null }
            });
            mapStep.set(Number(st.id), this._lastInsertId('skill_pipeline_steps'));
        }
        for (const r of data.skill_runs || []) {
            const pid = mapProject.get(Number(r.project_id));
            if (pid === undefined) continue;
            if (r.uid && hasUid('skill_runs')) {
                const ex = this.query("SELECT id FROM skill_runs WHERE uid = ? LIMIT 1", [r.uid]);
                if (ex.length > 0) { mapRun.set(Number(r.id), ex[0].id); continue; }
            }
            this._insertDynamicRow(this, 'skill_runs', r, { omitCols: ['id', 'rev', 'rev_device'], overrides: { project_id: pid } });
            mapRun.set(Number(r.id), this._lastInsertId('skill_runs'));
        }
        for (const rs of data.skill_run_steps || []) {
            const rid = mapRun.get(Number(rs.run_id));
            if (rid === undefined) continue;
            if (rs.uid && hasUid('skill_run_steps')) {
                const ex = this.query("SELECT id FROM skill_run_steps WHERE uid = ? LIMIT 1", [rs.uid]);
                if (ex.length > 0) continue;
            }
            this._insertDynamicRow(this, 'skill_run_steps', rs, {
                omitCols: ['id', 'rev', 'rev_device'],
                overrides: { run_id: rid, step_id: mapStep.get(Number(rs.step_id)) ?? null, skill_id: mapSkill.get(Number(rs.skill_id)) ?? null }
            });
        }
        for (const a of data.skill_artifacts || []) {
            const pid = mapProject.get(Number(a.project_id));
            if (pid === undefined) continue;
            if (a.uid && hasUid('skill_artifacts')) {
                const ex = this.query("SELECT id FROM skill_artifacts WHERE uid = ? LIMIT 1", [a.uid]);
                if (ex.length > 0) { mapArtifact.set(Number(a.id), ex[0].id); continue; }
            }
            // UNIQUE(project_id, title): imported duplicates get a numeric suffix instead of failing
            const base = a.title || 'Artifact';
            let title = base, n = 2;
            while (this.query("SELECT id FROM skill_artifacts WHERE project_id = ? AND title = ?", [pid, title]).length > 0) {
                title = `${base} ${n++}`;
            }
            const rid = (a.run_id === undefined || a.run_id === null) ? null : (mapRun.get(Number(a.run_id)) ?? null);
            this._insertDynamicRow(this, 'skill_artifacts', a, { omitCols: ['id', 'rev', 'rev_device'], overrides: { project_id: pid, run_id: rid, title } });
            mapArtifact.set(Number(a.id), this._lastInsertId('skill_artifacts'));
        }
        for (const m of data.skill_project_messages || []) {
            const pid = mapProject.get(Number(m.project_id));
            if (pid === undefined) continue;
            if (m.uid && hasUid('skill_project_messages')) {
                const ex = this.query("SELECT id FROM skill_project_messages WHERE uid = ? LIMIT 1", [m.uid]);
                if (ex.length > 0) continue;
            }
            let meta = m.meta ?? null;
            if (meta) {
                try {
                    const obj = JSON.parse(meta);
                    if (obj && typeof obj === 'object') {
                        if (obj.runId !== undefined && obj.runId !== null) obj.runId = mapRun.get(Number(obj.runId)) ?? null;
                        if (Array.isArray(obj.artifacts)) {
                            obj.artifacts = obj.artifacts.map(id => mapArtifact.get(Number(id))).filter(v => v !== undefined);
                        }
                        meta = JSON.stringify(obj);
                    }
                } catch (e) { /* keep raw string when meta is not JSON */ }
            }
            this._insertDynamicRow(this, 'skill_project_messages', m, { omitCols: ['id', 'rev', 'rev_device'], overrides: { project_id: pid, meta } });
        }
    },

    // --- Chat Operations ---

    createChat(title = 'Новый чат') {
        this.run("INSERT INTO chats (title) VALUES (?)", [title]);
        const res = this.exec("SELECT last_insert_rowid() as id");
        let id = (res && res[0] && res[0].values && res[0].values[0]) ? res[0].values[0][0] : null;

        if (id === null || id === 0) {
            // Implements a query-based boundary fallback to retrieve identifier targets safely
            const fallback = this.query("SELECT id FROM chats ORDER BY id DESC LIMIT 1");
            id = fallback.length > 0 ? fallback[0].id : 1;
            console.log("DB: createChat used fallback ID:", id);
        }

        return id;
    },

    getChats() {
        return this.query("SELECT * FROM chats ORDER BY sort_order ASC, updated_at DESC");
    },

    deleteChat(id) {
        if (this.tableExists('artifact_storage')) {
            const escLike = (v) => String(v).replace(/[\\%_]/g, '\\$&');
            const uid = this.getChatUid(id);
            this.run(
                "DELETE FROM artifact_storage WHERE scope_key LIKE ? ESCAPE '\\' OR scope_key LIKE ? ESCAPE '\\'",
                [`chat:${escLike(uid)}:%`, `chat:id:${escLike(id)}:%`],
                false
            );
        }
        if (this.tableExists('_local_memory_index')) {
            this.run("DELETE FROM _local_memory_index WHERE chat_id = ?", [id], false);
        }
        this.run("DELETE FROM chat_chapters WHERE chat_id = ?", [id], false);
        this.run("DELETE FROM chat_sections WHERE chat_id = ?", [id], false);
        this.run("DELETE FROM chat_artifacts WHERE chat_id = ?", [id], false);
        this.run("DELETE FROM messages WHERE chat_id = ?", [id], false);
        this.run("DELETE FROM chats WHERE id = ?", [id]);
    },

    // --- Chat Artifacts (latest version per chat+title) ---

    saveChatArtifact(chatId, title, type, code) {
        try {
            const existing = this.query("SELECT id FROM chat_artifacts WHERE chat_id = ? AND title = ?", [chatId, title]);
            if (existing && existing.length > 0) {
                this.run("UPDATE chat_artifacts SET type = ?, code = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", [type, code, existing[0].id]);
            } else {
                this.run("INSERT INTO chat_artifacts (chat_id, title, type, code) VALUES (?, ?, ?, ?)", [chatId, title, type, code]);
            }
            return true;
        } catch (e) {
            console.error('DB.saveChatArtifact failed', e);
            return false;
        }
    },

    getChatArtifact(chatId, title) {
        try {
            const rows = this.query("SELECT * FROM chat_artifacts WHERE chat_id = ? AND title = ? LIMIT 1", [chatId, title]);
            return (rows && rows.length > 0) ? rows[0] : null;
        } catch (e) {
            console.error('DB.getChatArtifact failed', e);
            return null;
        }
    },

    getLatestChatArtifact(chatId) {
        try {
            const rows = this.query("SELECT * FROM chat_artifacts WHERE chat_id = ? ORDER BY updated_at DESC, id DESC LIMIT 1", [chatId]);
            return (rows && rows.length > 0) ? rows[0] : null;
        } catch (e) {
            console.error('DB.getLatestChatArtifact failed', e);
            return null;
        }
    },

    // --- Per-Artifact Sandbox Storage ---

    ARTIFACT_STORAGE_LIMITS: {
        maxKeys: 100,
        maxKeyBytes: 256,
        maxValueBytes: 262144,
        maxScopeBytes: 2097152
    },

    _utf8ByteLength(str) {
        const s = String(str ?? '');
        if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s).length;
        try { return unescape(encodeURIComponent(s)).length; } catch (_) { return s.length * 2; }
    },

    getChatUid(chatId) {
        if (chatId === null || chatId === undefined) return '';
        try {
            if (this.hasColumn('chats', 'uid')) {
                const rows = this.query("SELECT uid FROM chats WHERE id = ? LIMIT 1", [chatId]);
                if (rows.length > 0 && rows[0].uid) return String(rows[0].uid);
            }
        } catch (_) {}
        return `id:${chatId}`;
    },

    getSkillProjectUid(projectId) {
        if (projectId === null || projectId === undefined) return '';
        try {
            if (this.hasColumn('skill_projects', 'uid')) {
                const rows = this.query("SELECT uid FROM skill_projects WHERE id = ? LIMIT 1", [projectId]);
                if (rows.length > 0 && rows[0].uid) return String(rows[0].uid);
            }
        } catch (_) {}
        return `id:${projectId}`;
    },

    getArtifactScopeKey({ source, type, title, chatId, projectId, isPrivate } = {}) {
        if (isPrivate || type === 'doc' || !title) return null;
        const cleanTitle = String(title);
        if (source === 'module') return `module:${type || 'app'}:${cleanTitle}`;
        if (source === 'skill' && projectId !== null && projectId !== undefined) {
            return `skill:${this.getSkillProjectUid(projectId)}:${cleanTitle}`;
        }
        if (source === 'chat' && chatId !== null && chatId !== undefined) {
            return `chat:${this.getChatUid(chatId)}:${cleanTitle}`;
        }
        return null;
    },

    getArtifactStorage(scopeKey) {
        if (!scopeKey || !this.db || !this.tableExists('artifact_storage')) return {};
        try {
            const rows = this.query("SELECT key, value FROM artifact_storage WHERE scope_key = ? ORDER BY id ASC", [scopeKey]);
            const out = {};
            for (const r of rows) out[r.key] = r.value === null || r.value === undefined ? '' : String(r.value);
            return out;
        } catch (e) {
            console.warn('DB.getArtifactStorage failed', e);
            return {};
        }
    },

    hasArtifactStorage(scopeKey) {
        if (!scopeKey || !this.db || !this.tableExists('artifact_storage')) return false;
        try {
            return this.query("SELECT 1 FROM artifact_storage WHERE scope_key = ? LIMIT 1", [scopeKey]).length > 0;
        } catch (_) {
            return false;
        }
    },

    getArtifactStorageScopes() {
        if (!this.db || !this.tableExists('artifact_storage')) return new Set();
        try {
            const rows = this.query("SELECT DISTINCT scope_key FROM artifact_storage");
            return new Set(rows.map(r => r.scope_key).filter(Boolean));
        } catch (_) {
            return new Set();
        }
    },

    setArtifactStorageItem(scopeKey, key, value, autoSave = false) {
        if (!scopeKey || typeof scopeKey !== 'string') throw new Error('Invalid storage scope');
        if (!this.db || !this.tableExists('artifact_storage')) throw new Error('Artifact storage table missing');

        const lim = this.ARTIFACT_STORAGE_LIMITS;
        const k = String(key ?? '');
        const v = String(value ?? '');
        const keyBytes = this._utf8ByteLength(k);
        const valBytes = this._utf8ByteLength(v);

        if (keyBytes === 0 || keyBytes > lim.maxKeyBytes) {
            throw new Error('QuotaExceededError: invalid key length');
        }
        if (valBytes > lim.maxValueBytes) {
            throw new Error('QuotaExceededError: value exceeds 256 KB limit');
        }

        const rows = this.query("SELECT key, value FROM artifact_storage WHERE scope_key = ?", [scopeKey]);
        let exists = false;
        let otherBytes = 0;
        for (const r of rows) {
            if (r.key === k) {
                exists = true;
                continue;
            }
            otherBytes += this._utf8ByteLength(r.key) + this._utf8ByteLength(r.value || '');
        }
        if (!exists && rows.length >= lim.maxKeys) {
            throw new Error('QuotaExceededError: too many keys');
        }
        if (otherBytes + keyBytes + valBytes > lim.maxScopeBytes) {
            throw new Error('QuotaExceededError: storage limit exceeded');
        }

        this.run(
            `INSERT INTO artifact_storage (scope_key, key, value, updated_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)
             ON CONFLICT(scope_key, key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`,
            [scopeKey, k, v],
            autoSave
        );
        return true;
    },

    removeArtifactStorageItem(scopeKey, key, autoSave = false) {
        if (!scopeKey || !this.db || !this.tableExists('artifact_storage')) return false;
        this.run("DELETE FROM artifact_storage WHERE scope_key = ? AND key = ?", [scopeKey, String(key ?? '')], autoSave);
        return true;
    },

    clearArtifactStorage(scopeKey, autoSave = true) {
        if (!scopeKey || !this.db || !this.tableExists('artifact_storage')) return false;
        this.run("DELETE FROM artifact_storage WHERE scope_key = ?", [scopeKey], autoSave);
        return true;
    },

    copyArtifactStorage(fromScopeKey, toScopeKey, { overwrite = false } = {}) {
        if (!fromScopeKey || !toScopeKey || fromScopeKey === toScopeKey) return false;
        if (!this.db || !this.tableExists('artifact_storage')) return false;
        if (!overwrite && this.hasArtifactStorage(toScopeKey)) return false;

        const rows = this.query("SELECT key, value FROM artifact_storage WHERE scope_key = ? ORDER BY id ASC", [fromScopeKey]);
        if (rows.length === 0) return false;

        if (overwrite) {
            this.run("DELETE FROM artifact_storage WHERE scope_key = ?", [toScopeKey], false);
        }
        for (const r of rows) {
            this.run(
                `INSERT INTO artifact_storage (scope_key, key, value, updated_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)
                 ON CONFLICT(scope_key, key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`,
                [toScopeKey, r.key, r.value ?? ''],
                false
            );
        }
        this.save();
        return true;
    },

    getMessages(chatId) {
        return this.query("SELECT * FROM messages WHERE chat_id = ? ORDER BY id ASC", [chatId]);
    },

    saveMessage(chatId, role, content, emotion = '', isHTML = false, fileNames = null) {
        const isHtmlVal = isHTML ? 1 : 0;
        const attachmentsVal = (Array.isArray(fileNames) && fileNames.length > 0) ? JSON.stringify(fileNames) : null;
        // autoSave=false keeps last_insert_rowid() reliable for the id read below
        this.run("INSERT INTO messages (chat_id, role, content, emotion, is_html, attachments) VALUES (?, ?, ?, ?, ?, ?)", [chatId, role, content, emotion, isHtmlVal, attachmentsVal], false);
        const res = this.exec("SELECT last_insert_rowid() as id");
        const id = (res && res[0] && res[0].values && res[0].values[0]) ? res[0].values[0][0] : null;
        this.run("UPDATE chats SET updated_at = CURRENT_TIMESTAMP WHERE id = ?", [chatId], false);
        this.save();
        return id;
    },

    deleteMessage(id) {
        if (id === null || id === undefined) return false;
        this.run("UPDATE chat_chapters SET anchor_message_id = NULL WHERE anchor_message_id = ?", [id], false);
        this.run("DELETE FROM messages WHERE id = ?", [id]);
        return true;
    },

    setMessageReaction(messageId, reaction = '') {
        if (messageId === null || messageId === undefined || !this.db) return false;
        if (!this.hasColumn || !this.hasColumn('messages', 'reaction')) return false;
        this.run("UPDATE messages SET reaction = ? WHERE id = ?", [String(reaction || ''), messageId]);
        return true;
    },

    updateChatTitle(id, title) {
        this.run("UPDATE chats SET title = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", [title, id]);
        this.save();
    },

    updateChatOrder(id, order, autoSave = true) {
        this.run("UPDATE chats SET sort_order = ? WHERE id = ?", [order, id], autoSave);
    },

    // --- Folders & Favorites ---

    createFolder(title = '') {
        this.run("INSERT INTO folders (title, sort_order) VALUES (?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM folders))", [title], false);
        const res = this.exec("SELECT last_insert_rowid() as id");
        const id = (res && res[0] && res[0].values && res[0].values[0]) ? res[0].values[0][0] : null;
        this.save();
        return id;
    },

    getFolders() {
        return this.query("SELECT * FROM folders ORDER BY sort_order ASC, id ASC");
    },

    renameFolder(id, title) {
        this.run("UPDATE folders SET title = ? WHERE id = ?", [title, id]);
    },

    updateFolderOrder(id, order, autoSave = true) {
        this.run("UPDATE folders SET sort_order = ? WHERE id = ?", [order, id], autoSave);
    },

    deleteFolder(id) {
        this.run("UPDATE chats SET folder_id = NULL WHERE folder_id = ?", [id], false);
        this.run("DELETE FROM folders WHERE id = ?", [id]);
    },

    setChatFolder(chatId, folderId, autoSave = true) {
        this.run("UPDATE chats SET folder_id = ? WHERE id = ?", [folderId, chatId], autoSave);
    },

    setChatFavorite(chatId, isFavorite) {
        this.run("UPDATE chats SET is_favorite = ? WHERE id = ?", [isFavorite ? 1 : 0, chatId]);
    },

    // --- Sections & Chapters (in-chat navigation) ---

    createSection(chatId, title = '') {
        this.run("INSERT INTO chat_sections (chat_id, title, sort_order) VALUES (?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM chat_sections WHERE chat_id = ?))", [chatId, title, chatId], false);
        const res = this.exec("SELECT last_insert_rowid() as id");
        const id = (res && res[0] && res[0].values && res[0].values[0]) ? res[0].values[0][0] : null;
        this.save();
        return id;
    },

    getSections(chatId) {
        return this.query("SELECT * FROM chat_sections WHERE chat_id = ? ORDER BY sort_order ASC, id ASC", [chatId]);
    },

    renameSection(id, title) {
        this.run("UPDATE chat_sections SET title = ? WHERE id = ?", [title, id]);
    },

    deleteSection(id) {
        if (this.tableExists('_local_memory_index')) {
            const chaps = this.query("SELECT id FROM chat_chapters WHERE section_id = ?", [id]);
            for (const ch of chaps) {
                this.run("DELETE FROM _local_memory_index WHERE source_key = ?", [`chapter:${ch.id}`], false);
            }
        }
        this.run("DELETE FROM chat_chapters WHERE section_id = ?", [id], false);
        this.run("DELETE FROM chat_sections WHERE id = ?", [id]);
    },

    createChapter(chatId, sectionId, title = '', anchorMessageId = null) {
        this.run("INSERT INTO chat_chapters (chat_id, section_id, title, anchor_message_id, sort_order) VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM chat_chapters WHERE section_id = ?))", [chatId, sectionId, title, anchorMessageId, sectionId], false);
        const res = this.exec("SELECT last_insert_rowid() as id");
        const id = (res && res[0] && res[0].values && res[0].values[0]) ? res[0].values[0][0] : null;
        this.save();
        return id;
    },

    getChaptersByChat(chatId) {
        return this.query("SELECT * FROM chat_chapters WHERE chat_id = ? ORDER BY section_id ASC, sort_order ASC, id ASC", [chatId]);
    },

    renameChapter(id, title) {
        this.run("UPDATE chat_chapters SET title = ? WHERE id = ?", [title, id]);
    },

    updateChapterAnchor(id, anchorMessageId) {
        this.run("UPDATE chat_chapters SET anchor_message_id = ? WHERE id = ?", [anchorMessageId, id]);
    },

    deleteChapter(id) {
        if (this.tableExists('_local_memory_index')) {
            this.run("DELETE FROM _local_memory_index WHERE source_key = ?", [`chapter:${id}`], false);
        }
        this.run("DELETE FROM chat_chapters WHERE id = ?", [id]);
    },

    // --- Memory & Vector Search ---

    _normalizeFactCategory(category) {
        const raw = String(category || '').toLowerCase().trim();
        if (raw === 'current' || raw === 'temporary' || raw === 'текущее' || raw === 'ағымдағы') return 'current';
        return 'permanent';
    },

    _normalizeEmbeddingArray(embeddingArray) {
        if (Array.isArray(embeddingArray)) return embeddingArray;
        if (embeddingArray && embeddingArray.data) return Array.from(embeddingArray.data);
        if (embeddingArray && embeddingArray[0] && Array.isArray(embeddingArray[0])) return embeddingArray[0];
        return [];
    },

    saveFact(content, category, embeddingArray, modelName = '') {
        try {
            const arr = this._normalizeEmbeddingArray(embeddingArray);
            if (!arr || arr.length === 0) {
                console.warn('DB.saveFact: empty or invalid embedding for fact:', content);
            }

            const normCat = this._normalizeFactCategory(category);
            const nowIso = new Date().toISOString();
            const embeddingStr = JSON.stringify(arr);
            const activeModel = modelName || (typeof window !== 'undefined' && window.semanticCore?.modelName) || '';
            if (this.hasColumn && this.hasColumn('memory_facts', 'updated_at')) {
                this.run(
                    "INSERT INTO memory_facts (content, category, embedding, updated_at) VALUES (?, ?, ?, ?)",
                    [content, normCat, embeddingStr, nowIso],
                    false
                );
            } else {
                this.run("INSERT INTO memory_facts (content, category, embedding) VALUES (?, ?, ?)", [content, normCat, embeddingStr], false);
            }
            const factId = this._lastInsertId('memory_facts');
            if (factId && activeModel && arr.length > 0 && this.tableExists('_local_fact_embeddings')) {
                this.run(
                    "INSERT OR REPLACE INTO _local_fact_embeddings (fact_id, model, content, embedding) VALUES (?, ?, ?, ?)",
                    [factId, activeModel, content, embeddingStr],
                    false
                );
            }
            let savePromise = null;
            if (this.save) {
                savePromise = this.save().catch(e => { console.warn('DB.saveFact: save() failed', e); });
            }
            console.debug('DB.saveFact: saved memory', { content, category: normCat, embeddingLen: arr.length });
            return savePromise;
        } catch (e) {
            console.error('DB.saveFact failed', e, { content, category });
        }
    },

    deleteFact(id) {
        if (this.tableExists('_local_fact_embeddings')) {
            this.run("DELETE FROM _local_fact_embeddings WHERE fact_id = ?", [id], false);
        }
        this.run("DELETE FROM memory_facts WHERE id = ?", [id]);
    },

    updateFact(id, content, embeddingArray, modelName = '', category = null) {
        try {
            const arr = this._normalizeEmbeddingArray(embeddingArray);
            const embeddingStr = JSON.stringify(arr);
            const activeModel = modelName || (typeof window !== 'undefined' && window.semanticCore?.modelName) || '';
            const nowIso = new Date().toISOString();
            const hasUpdated = this.hasColumn && this.hasColumn('memory_facts', 'updated_at');
            if (category !== null && category !== undefined) {
                const normCat = this._normalizeFactCategory(category);
                if (hasUpdated) {
                    this.run("UPDATE memory_facts SET content = ?, category = ?, embedding = ?, updated_at = ? WHERE id = ?", [content, normCat, embeddingStr, nowIso, id], false);
                } else {
                    this.run("UPDATE memory_facts SET content = ?, category = ?, embedding = ? WHERE id = ?", [content, normCat, embeddingStr, id], false);
                }
            } else if (hasUpdated) {
                this.run("UPDATE memory_facts SET content = ?, embedding = ?, updated_at = ? WHERE id = ?", [content, embeddingStr, nowIso, id], false);
            } else {
                this.run("UPDATE memory_facts SET content = ?, embedding = ? WHERE id = ?", [content, embeddingStr, id], false);
            }
            if (this.tableExists('_local_fact_embeddings')) {
                if (activeModel && arr.length > 0) {
                    this.run(
                        "INSERT OR REPLACE INTO _local_fact_embeddings (fact_id, model, content, embedding) VALUES (?, ?, ?, ?)",
                        [id, activeModel, content, embeddingStr],
                        false
                    );
                } else {
                    // Never keep an old-model or old-text vector when the fact was edited offline
                    this.run("DELETE FROM _local_fact_embeddings WHERE fact_id = ?", [id], false);
                }
            }
            let savePromise = null;
            if (this.save) {
                savePromise = this.save().catch(e => { console.warn('DB.updateFact: save() failed', e); });
            }
            console.debug('DB.updateFact: updated memory', { id, content });
            return savePromise;
        } catch (e) {
            console.error('DB.updateFact failed', e, { id, content });
        }
    },

    updateFactCategory(id, category) {
        const normCat = this._normalizeFactCategory(category);
        const nowIso = new Date().toISOString();
        if (this.hasColumn && this.hasColumn('memory_facts', 'updated_at')) {
            this.run("UPDATE memory_facts SET category = ?, updated_at = ? WHERE id = ?", [normCat, nowIso, id]);
        } else {
            this.run("UPDATE memory_facts SET category = ? WHERE id = ?", [normCat, id]);
        }
        return normCat;
    },

    getMemories() {
        return this.query("SELECT * FROM memory_facts ORDER BY id DESC");
    },

    async ensureLocalFactEmbeddings(semanticCoreInstance, { forceReindex = false } = {}) {
        if (!this.db || !semanticCoreInstance || !semanticCoreInstance.isReady || !semanticCoreInstance.modelName) return 0;
        if (!this.tableExists('_local_fact_embeddings')) return 0;

        const model = semanticCoreInstance.modelName;
        // Prune orphaned local fact embeddings deleted via Cloud Sync or partial transfer
        this.run("DELETE FROM _local_fact_embeddings WHERE fact_id NOT IN (SELECT id FROM memory_facts)", [], false);
        if (forceReindex) {
            this.run("DELETE FROM _local_fact_embeddings WHERE model <> ?", [model], false);
        }

        const facts = forceReindex
            ? this.query("SELECT id, content FROM memory_facts ORDER BY id ASC")
            : this.query(
                `SELECT f.id, f.content FROM memory_facts f
                 LEFT JOIN _local_fact_embeddings l ON l.fact_id = f.id
                 WHERE l.fact_id IS NULL OR l.model <> ? OR l.content <> f.content
                 ORDER BY f.id ASC`,
                [model]
            );

        if (!facts.length) return 0;
        let updated = 0;
        for (let i = 0; i < facts.length; i++) {
            const fact = facts[i];
            if (!fact || !fact.content) continue;
            if (semanticCoreInstance.modelName !== model) break;
            try {
                const vec = await semanticCoreInstance.getEmbedding(fact.content, 'passage');
                const arr = this._normalizeEmbeddingArray(vec);
                if (arr.length > 0) {
                    this.run(
                        "INSERT OR REPLACE INTO _local_fact_embeddings (fact_id, model, content, embedding) VALUES (?, ?, ?, ?)",
                        [fact.id, model, fact.content, JSON.stringify(arr)],
                        false
                    );
                    updated++;
                }
            } catch (e) {
                console.warn('DB.ensureLocalFactEmbeddings: skipped fact', fact.id, e);
            }
            if ((i + 1) % 3 === 0) {
                await new Promise(r => setTimeout(r, 15));
            }
        }
        if (updated > 0 && this.save) {
            await this.save().catch(e => console.warn('DB.ensureLocalFactEmbeddings: save() failed', e));
        }
        return updated;
    },

    _lexicalTokens(text) {
        const STOP = new Set([
            'как', 'что', 'это', 'для', 'или', 'при', 'без', 'про', 'под', 'над', 'кто', 'где', 'когда', 'почему',
            'мне', 'меня', 'мой', 'моя', 'мое', 'мои', 'твой', 'его', 'она', 'они', 'нас', 'вас', 'уже', 'еще', 'ещё',
            'the', 'and', 'for', 'with', 'this', 'that', 'from', 'have', 'has', 'are', 'was', 'were', 'you', 'your', 'about', 'what',
            'мен', 'пен', 'бен', 'бір', 'үшін', 'және', 'бұл', 'сол', 'бар', 'жоқ', 'қалай', 'неге', 'қайда', 'менің', 'сенің'
        ]);
        return String(text || '')
            .toLowerCase()
            .split(/[^a-zа-яёәіңөұүқғһ0-9]+/i)
            .filter(w => w.length >= 3 && !STOP.has(w));
    },

    searchFactsLexical(queryText, limit = 5) {
        if (!this.db || !queryText) return [];
        const tokens = this._lexicalTokens(queryText);
        if (!tokens.length) return [];

        const hasUpdated = this.hasColumn && this.hasColumn('memory_facts', 'updated_at');
        const facts = this.query(hasUpdated
            ? "SELECT id, content, category, created_at, updated_at FROM memory_facts"
            : "SELECT id, content, category, created_at FROM memory_facts");
        const scored = [];
        for (const fact of facts) {
            const lc = String(fact.content || '').toLowerCase();
            if (!lc) continue;
            let hits = 0;
            for (const tok of tokens) {
                if (lc.includes(tok)) hits++;
            }
            if (hits > 0) {
                scored.push({ ...fact, similarity: hits / tokens.length });
            }
        }
        return scored.sort((a, b) => b.similarity - a.similarity).slice(0, limit);
    },

    async searchFacts(queryEmbedding, threshold = null, limit = 5, activeModel = '') {
        const model = activeModel || (typeof window !== 'undefined' && window.semanticCore?.modelName) || 'Xenova/all-MiniLM-L6-v2';
        const effectiveThreshold = threshold !== null && threshold !== undefined
            ? Number(threshold)
            : ((typeof window !== 'undefined' && window.semanticCore?.getThresholds)
                ? window.semanticCore.getThresholds().search
                : 0.4);

        const hasLocal = this.tableExists('_local_fact_embeddings');
        const facts = hasLocal
            ? this.query(
                `SELECT f.*, l.embedding AS local_embedding
                 FROM memory_facts f
                 LEFT JOIN _local_fact_embeddings l
                   ON l.fact_id = f.id AND l.model = ? AND l.content = f.content`,
                [model]
            )
            : this.query("SELECT * FROM memory_facts");
        const results = [];

        const nowMs = Date.now();
        for (const fact of facts) {
            try {
                // Strictly use model-matched vectors when _local_fact_embeddings exists so
                // 384d MiniLM and 384d E5 vectors can never be compared against each other.
                const rawEmb = hasLocal ? fact.local_embedding : fact.embedding;
                if (!rawEmb) continue;

                const factEmbedding = JSON.parse(rawEmb || '[]');
                if (!Array.isArray(factEmbedding) || !Array.isArray(queryEmbedding) || factEmbedding.length === 0 || queryEmbedding.length === 0) {
                    continue;
                }
                if (factEmbedding.length !== queryEmbedding.length) {
                    continue;
                }
                const similarity = this._cosineSimilarity(queryEmbedding, factEmbedding);
                if (similarity >= effectiveThreshold) {
                    const normCat = this._normalizeFactCategory(fact.category);
                    let score = similarity;
                    if (normCat === 'current') {
                        const tsRaw = fact.updated_at || fact.created_at || '';
                        const ts = tsRaw ? Date.parse(String(tsRaw).includes('T') ? tsRaw : `${tsRaw.replace(' ', 'T')}Z`) : NaN;
                        if (Number.isFinite(ts)) {
                            const ageDays = Math.max(0, (nowMs - ts) / 86400000);
                            if (ageDays <= 30) score += 0.03;
                            else if (ageDays > 90) score -= 0.04;
                        }
                    }
                    results.push({ ...fact, category: normCat, similarity, _score: score });
                }
            } catch (e) {
                console.warn('DB.searchFacts: failed to parse/compare embedding for fact', fact.id, e);
                continue;
            }
        }

        return results.sort((a, b) => b._score - a._score).slice(0, limit);
    },

    // --- Cross-Chat & Chapter Local Vector Index ---

    _stripPlainText(raw) {
        return String(raw || '')
            .replace(/<pre[\s\S]*?<\/pre>/gi, ' ')
            .replace(/<code[\s\S]*?<\/code>/gi, ' ')
            .replace(/```[\s\S]*?```/g, ' ')
            .replace(/\[\[[\s\S]*?\]\]/g, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    },

    buildChatDigest(chatId, { force = false, autoSave = false } = {}) {
        if (!this.db || !chatId) return '';
        const chatRows = this.query("SELECT id, title, summary, summary_msg_count FROM chats WHERE id = ?", [chatId]);
        if (!chatRows.length) return '';
        const chat = chatRows[0];
        const msgs = this.query("SELECT id, role, content FROM messages WHERE chat_id = ? ORDER BY id ASC", [chatId]);
        if (msgs.length < 4) return '';

        const prevCount = Number(chat.summary_msg_count || 0);
        if (!force && chat.summary && Math.abs(msgs.length - prevCount) < 4) {
            return String(chat.summary);
        }

        const chapters = this.getChaptersByChat ? this.getChaptersByChat(chatId) : [];
        const chapTitles = chapters.map(c => String(c.title || '').trim()).filter(Boolean).slice(0, 6);
        const userSnippets = [];
        const takeMsgs = msgs.length <= 6 ? msgs : [...msgs.slice(0, 2), ...msgs.slice(-4)];
        for (const m of takeMsgs) {
            const clean = this._stripPlainText(m.content);
            if (!clean) continue;
            if (m.role === 'user') userSnippets.push(clean.slice(0, 95));
            else if (userSnippets.length < 2) userSnippets.push(clean.slice(0, 75));
        }

        const parts = [];
        if (chat.title) parts.push(String(chat.title).trim());
        if (chapTitles.length) parts.push(`[${chapTitles.join(', ')}]`);
        if (userSnippets.length) parts.push(userSnippets.join(' / '));
        const digest = parts.join(' - ').slice(0, 360).trim();

        if (digest && this.hasColumn && this.hasColumn('chats', 'summary')) {
            this.run(
                "UPDATE chats SET summary = ?, summary_msg_count = ? WHERE id = ?",
                [digest, msgs.length, chatId],
                autoSave
            );
        }
        return digest;
    },

    async indexChatAndChapters(chatId, semanticCoreInstance, { force = false } = {}) {
        if (!this.db || !chatId) return 0;
        // Always update chats.summary so offline lexical search still discovers chats before the semantic model loads.
        const digest = this.buildChatDigest(chatId, { force, autoSave: true });
        if (!semanticCoreInstance || !semanticCoreInstance.isReady || !semanticCoreInstance.modelName) return 0;
        if (!this.tableExists('_local_memory_index')) return 0;

        const model = semanticCoreInstance.modelName;
        const chat = this.query("SELECT id, title, updated_at FROM chats WHERE id = ?", [chatId])[0];
        if (!chat) return 0;

        let indexed = 0;
        const nowIso = chat.updated_at || new Date().toISOString();
        if (digest) {
            const existing = this.query("SELECT content, model FROM _local_memory_index WHERE source_key = ?", [`chat:${chatId}`])[0];
            if (force || !existing || existing.model !== model || existing.content !== digest) {
                try {
                    const vec = await semanticCoreInstance.getEmbedding(digest, 'passage');
                    const arr = this._normalizeEmbeddingArray(vec);
                    if (arr.length > 0) {
                        this.run(
                            "INSERT OR REPLACE INTO _local_memory_index (source_key, source_type, chat_id, title, content, model, embedding, updated_at) VALUES (?, 'chat', ?, ?, ?, ?, ?, ?)",
                            [`chat:${chatId}`, chatId, String(chat.title || 'Chat'), digest, model, JSON.stringify(arr), nowIso],
                            false
                        );
                        indexed++;
                    }
                } catch (e) {
                    console.warn('DB.indexChatAndChapters chat failed', chatId, e);
                }
            }
        }

        const sections = this.getSections ? this.getSections(chatId) : [];
        const sectionById = new Map(sections.map(s => [s.id, s.title]));
        const chapters = this.getChaptersByChat ? this.getChaptersByChat(chatId) : [];
        for (const ch of chapters) {
            const secTitle = sectionById.get(ch.section_id) || '';
            let anchorText = '';
            if (ch.anchor_message_id) {
                const row = this.query("SELECT content FROM messages WHERE id = ?", [ch.anchor_message_id])[0];
                if (row && row.content) anchorText = this._stripPlainText(row.content).slice(0, 140);
            }
            const chapContent = [chat.title, secTitle, ch.title, anchorText].filter(Boolean).join(' - ').slice(0, 300);
            if (!chapContent) continue;
            const key = `chapter:${ch.id}`;
            const existing = this.query("SELECT content, model FROM _local_memory_index WHERE source_key = ?", [key])[0];
            if (force || !existing || existing.model !== model || existing.content !== chapContent) {
                try {
                    const vec = await semanticCoreInstance.getEmbedding(chapContent, 'passage');
                    const arr = this._normalizeEmbeddingArray(vec);
                    if (arr.length > 0) {
                        this.run(
                            "INSERT OR REPLACE INTO _local_memory_index (source_key, source_type, chat_id, title, content, model, embedding, updated_at) VALUES (?, 'chapter', ?, ?, ?, ?, ?, ?)",
                            [key, chatId, `${chat.title || 'Chat'}: ${ch.title || ''}`, chapContent, model, JSON.stringify(arr), ch.created_at || nowIso],
                            false
                        );
                        indexed++;
                    }
                } catch (e) {
                    console.warn('DB.indexChatAndChapters chapter failed', ch.id, e);
                }
            }
        }

        if (indexed > 0 && this.save) {
            await this.save().catch(e => console.warn('DB.indexChatAndChapters save failed', e));
        }
        return indexed;
    },

    async ensureLocalCrossChatEmbeddings(semanticCoreInstance, { forceReindex = false } = {}) {
        if (!this.db || !semanticCoreInstance || !semanticCoreInstance.isReady || !semanticCoreInstance.modelName) return 0;
        if (!this.tableExists('_local_memory_index')) return 0;
        const model = semanticCoreInstance.modelName;
        this.run("DELETE FROM _local_memory_index WHERE chat_id NOT IN (SELECT id FROM chats)", [], false);
        this.run("DELETE FROM _local_memory_index WHERE source_type = 'chapter' AND source_key NOT IN (SELECT 'chapter:' || id FROM chat_chapters)", [], false);
        if (forceReindex) {
            this.run("DELETE FROM _local_memory_index WHERE model <> ?", [model], false);
        }
        const chats = this.query("SELECT id FROM chats ORDER BY updated_at DESC LIMIT 250");
        let total = 0;
        for (let i = 0; i < chats.length; i++) {
            if (semanticCoreInstance.modelName !== model) break;
            total += await this.indexChatAndChapters(chats[i].id, semanticCoreInstance, { force: forceReindex });
            if ((i + 1) % 3 === 0) await new Promise(r => setTimeout(r, 15));
        }
        return total;
    },

    async searchCrossChatMemories(queryEmbedding, excludeChatId = null, threshold = null, limit = 3, activeModel = '') {
        if (!this.db || !this.tableExists('_local_memory_index')) return [];
        const model = activeModel || (typeof window !== 'undefined' && window.semanticCore?.modelName) || 'Xenova/all-MiniLM-L6-v2';
        const effectiveThreshold = threshold !== null && threshold !== undefined
            ? Number(threshold)
            : ((typeof window !== 'undefined' && window.semanticCore?.getThresholds)
                ? window.semanticCore.getThresholds().search
                : 0.4);

        const rows = this.query("SELECT * FROM _local_memory_index WHERE model = ?", [model]);
        const results = [];
        for (const row of rows) {
            if (excludeChatId !== null && excludeChatId !== undefined && Number(row.chat_id) === Number(excludeChatId)) {
                continue;
            }
            try {
                const emb = JSON.parse(row.embedding || '[]');
                if (!Array.isArray(emb) || !Array.isArray(queryEmbedding) || emb.length === 0 || emb.length !== queryEmbedding.length) {
                    continue;
                }
                const similarity = this._cosineSimilarity(queryEmbedding, emb);
                if (similarity >= effectiveThreshold) {
                    results.push({ ...row, similarity });
                }
            } catch (_) {}
        }
        return results.sort((a, b) => b.similarity - a.similarity).slice(0, limit);
    },

    searchCrossChatLexical(queryText, excludeChatId = null, limit = 3) {
        if (!this.db || !queryText) return [];
        const tokens = this._lexicalTokens(queryText);
        if (!tokens.length) return [];

        const scored = [];
        const chats = this.query("SELECT id, title, summary, updated_at FROM chats WHERE summary IS NOT NULL AND summary != ''");
        for (const c of chats) {
            if (excludeChatId !== null && excludeChatId !== undefined && Number(c.id) === Number(excludeChatId)) continue;
            const hay = `${c.title || ''} ${c.summary || ''}`.toLowerCase();
            let hits = 0;
            for (const tok of tokens) { if (hay.includes(tok)) hits++; }
            if (hits > 0) {
                scored.push({ source_type: 'chat', chat_id: c.id, title: c.title, content: c.summary, updated_at: c.updated_at, similarity: hits / tokens.length });
            }
        }
        if (this.tableExists('chat_chapters')) {
            const chaps = this.query(
                `SELECT ch.id, ch.chat_id, ch.title, ch.created_at, c.title AS chat_title
                 FROM chat_chapters ch
                 JOIN chats c ON c.id = ch.chat_id`
            );
            for (const ch of chaps) {
                if (excludeChatId !== null && excludeChatId !== undefined && Number(ch.chat_id) === Number(excludeChatId)) continue;
                const hay = `${ch.chat_title || ''} ${ch.title || ''}`.toLowerCase();
                let hits = 0;
                for (const tok of tokens) { if (hay.includes(tok)) hits++; }
                if (hits > 0) {
                    scored.push({
                        source_type: 'chapter',
                        chat_id: ch.chat_id,
                        title: `${ch.chat_title || 'Chat'}: ${ch.title || ''}`,
                        content: ch.title || '',
                        updated_at: ch.created_at,
                        similarity: hits / tokens.length
                    });
                }
            }
        }
        return scored.sort((a, b) => b.similarity - a.similarity).slice(0, limit);
    },

    _cosineSimilarity(vecA, vecB) {
        try {
            let dotProduct = 0;
            let normA = 0;
            let normB = 0;
            const n = Math.min((vecA || []).length, (vecB || []).length);
            if (n === 0) return 0;
            for (let i = 0; i < n; i++) {
                dotProduct += vecA[i] * vecB[i];
                normA += vecA[i] * vecA[i];
                normB += vecB[i] * vecB[i];
            }
            if (normA === 0 || normB === 0) return 0;
            return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
        } catch (e) {
            console.error('DB._cosineSimilarity error', e);
            return 0;
        }
    },

    // --- Dashboard Stats ---

    getStats() {
        const count = (sql, params = []) => {
            try {
                const rows = this.query(sql, params);
                return rows.length ? Number(rows[0].c) || 0 : 0;
            } catch (e) {
                console.warn('DB.getStats: query failed', e);
                return 0;
            }
        };

        return {
            facts: count("SELECT COUNT(*) AS c FROM memory_facts"),
            chats: count("SELECT COUNT(*) AS c FROM chats"),
            messagesSent: count("SELECT COUNT(*) AS c FROM messages WHERE role = 'user'"),
            messagesReceived: count("SELECT COUNT(*) AS c FROM messages WHERE role = 'model'")
        };
    },

    getDesktopNotes() {
        return this.query('SELECT * FROM desktop_notes ORDER BY updated_at DESC, id DESC');
    },

    saveDesktopNote(id, title, content) {
        const now = new Date().toISOString();
        if (id !== null && id !== undefined) {
            this.run('UPDATE desktop_notes SET title = ?, content = ?, updated_at = ? WHERE id = ?', [title, content, now, id]);
            return id;
        }
        this.run('INSERT INTO desktop_notes (title, content, created_at, updated_at) VALUES (?, ?, ?, ?)', [title, content, now, now]);
        return this._lastInsertId('desktop_notes');
    },

    deleteDesktopNote(id) {
        this.run('DELETE FROM desktop_notes WHERE id = ?', [id]);
    },

    // --- Settings & Modules ---

    getSettings() {
        const rows = this.query("SELECT * FROM settings");
        const settings = {};
        rows.forEach(r => settings[r.key] = r.value);
        return settings;
    },

    saveSetting(key, value, autoSave = true) {
        // Secures systemic parameters preventing arbitrary manipulation via general mutation interfaces
        if (typeof key === 'string' && /(^personality$|^personality[_\.]|(^mood$)|(^sarcasm$)|(^humor$))/i.test(key)) {
            console.warn('Blocked attempt to set personality-related setting via saveSetting():', key);
            return;
        }
        this.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, value], autoSave);
    },

    getModules(type) {
        return this.query("SELECT * FROM modules_data WHERE type = ? ORDER BY id DESC", [type]);
    },

    moduleExists(type, name) {
        const existing = this.query("SELECT id FROM modules_data WHERE type = ? AND name = ?", [type, name]);
        return existing.length > 0;
    },

    saveModule(type, name, content, tags) {
        // Validates existing internal structural components
        const existing = this.query("SELECT id FROM modules_data WHERE type = ? AND name = ?", [type, name]);
        if (existing.length > 0) {
            this.run("UPDATE modules_data SET content = ?, tags = ? WHERE id = ?", [content, tags, existing[0].id]);
        } else {
            this.run("INSERT INTO modules_data (type, name, content, tags) VALUES (?, ?, ?, ?)", [type, name, content, tags]);
        }
    },

    updateModuleMeta(id, { name, tags, type } = {}) {
        const rows = this.query("SELECT id, type, name, tags FROM modules_data WHERE id = ? LIMIT 1", [id]);
        const old = rows && rows[0];
        if (!old) return { ok: false, reason: 'not_found' };

        const cleanName = String(name || '').trim();
        if (!cleanName) return { ok: false, reason: 'empty_name' };

        const allowedTypes = ['app', 'game', 'doc', 'analytics'];
        const cleanType = allowedTypes.includes(type) ? type : old.type;
        const cleanTags = String(tags ?? '').trim();

        const dup = this.query("SELECT id FROM modules_data WHERE type = ? AND name = ? AND id != ? LIMIT 1", [cleanType, cleanName, id]);
        if (dup.length > 0) return { ok: false, reason: 'duplicate' };

        const oldScope = this.getArtifactScopeKey({ source: 'module', type: old.type, title: old.name });
        const newScope = this.getArtifactScopeKey({ source: 'module', type: cleanType, title: cleanName });

        if (oldScope && newScope && oldScope !== newScope && this.tableExists('artifact_storage')) {
            const oldKeys = this.query("SELECT key FROM artifact_storage WHERE scope_key = ?", [oldScope]);
            for (const row of oldKeys) {
                this.run("DELETE FROM artifact_storage WHERE scope_key = ? AND key = ?", [newScope, row.key], false);
            }
            this.run("UPDATE artifact_storage SET scope_key = ? WHERE scope_key = ?", [newScope, oldScope], false);
        }

        this.run("UPDATE modules_data SET name = ?, tags = ?, type = ? WHERE id = ?", [cleanName, cleanTags, cleanType, id]);
        return {
            ok: true,
            id,
            oldType: old.type,
            oldName: old.name,
            type: cleanType,
            name: cleanName,
            tags: cleanTags,
            oldScope,
            newScope
        };
    },

    deleteModule(id) {
        if (this.tableExists('artifact_storage')) {
            const rows = this.query("SELECT type, name FROM modules_data WHERE id = ? LIMIT 1", [id]);
            if (rows.length > 0 && rows[0].type && rows[0].type !== 'plugin' && rows[0].name) {
                const scopeKey = this.getArtifactScopeKey({
                    source: 'module',
                    type: rows[0].type,
                    title: rows[0].name
                });
                if (scopeKey) {
                    this.run("DELETE FROM artifact_storage WHERE scope_key = ?", [scopeKey], false);
                }
            }
        }
        this.run("DELETE FROM modules_data WHERE id = ?", [id]);
    },

    // --- Persistence ---

    onStatusChange: null, // Callback function (status) => {}

    _notify(status) {
        if (this.onStatusChange) this.onStatusChange(status);
    },

    async save() {
        if (!this.db) return;

        // Ensure serialization to avoid overlapping write operations on fileHandle
        if (this._isSaving) {
            // Queue the save request if one is already in progress
            if (!this._nextSavePromise) {
                this._nextSavePromise = (async () => {
                    await this._savePromise;
                    this._nextSavePromise = null;
                    return await this.save();
                })();
            }
            return this._nextSavePromise;
        }

        this._isSaving = true;
        this._savePromise = (async () => {
            try {
                if (this.fileHandle && window.app && window.app.updateSyncStatus) window.app.updateSyncStatus('syncing');

                // Local-only freshness marker. Written directly so it neither ticks
                // the sync clock nor wakes the merge triggers.
                this.db.run("INSERT INTO settings (key, value) VALUES ('last_save_ts', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [Date.now().toString()]);
                const data = this.db.export();

                await localforage.setItem(this.dbPath, data);

                let fileWriteFailed = false;
                if (this.fileHandle) {
                    let writable = null;
                    try {
                        writable = await this.fileHandle.createWritable();
                        await writable.write(data);
                        await writable.close();
                        writable = null;
                    } catch (fileErr) {
                        fileWriteFailed = true;
                        if (writable) {
                            try { await writable.abort(); } catch (_) {}
                        }
                        console.error('DB.save: file write failed', fileErr);
                        window.app?.updateSyncStatus('error', fileErr?.message || String(fileErr || ''));
                    }
                }

                // Cloud sync: v2 merges snapshots, legacy pushes the file. Never both.
                let cloudActive = false;
                try {
                    if (!this._syncApplying && window.RemoteStorage && RemoteStorage.isUnlocked()) {
                        cloudActive = true;
                        if (window.SyncEngine?.isEnabled?.()) {
                            window.SyncEngine.onLocalSave();
                        } else {
                            RemoteStorage.schedulePush(data);
                        }
                    }
                } catch (remoteErr) {
                    console.warn('DB.save: remote scheduling failed', remoteErr);
                }

                if (!fileWriteFailed && window.app && window.app.updateSyncStatus) {
                    if (this.fileHandle && !cloudActive) {
                        setTimeout(() => window.app.updateSyncStatus('synced'), 500);
                    } else if (!this.fileHandle && !cloudActive) {
                        window.app.updateSyncStatus('cache');
                    }
                }
            } catch (e) {
                console.error("DB: Auto-save failed", e);
                if (window.app && window.app.updateSyncStatus) window.app.updateSyncStatus('error', e?.message || String(e || ''));
            } finally {
                this._isSaving = false;
            }
        })();

        return this._savePromise;
    },

    async setFileHandle(handle) {
        this.fileHandle = handle;
        if (!this.handleKey) this.handleKey = `aru_handle_${this.dbPath}`;
        await localforage.setItem(this.handleKey, handle);
        console.log("DB: File handle updated and saved for", this.dbPath);
    },

    // Set active DB key (for multiple DB support)
    async setActiveKey(key) {
        if (!key) return;
        this.dbPath = key;
        this.handleKey = `aru_handle_${this.dbPath}`;
        localStorage.setItem('aru_active_db', key);
        console.log('DB: Active DB key set and handleKey synced to', key);
    },

    async checkFilePermission(request = true) {
        if (!this.fileHandle) return false;
        try {
            const status = await this.fileHandle.queryPermission({ mode: 'readwrite' });
            if (status === 'granted') return true;

            if (request) {
                const result = await this.fileHandle.requestPermission({ mode: 'readwrite' });
                return result === 'granted';
            }
            return false;
        } catch (e) {
            console.error("DB: Error checking permissions", e);
            return false;
        }
    },

    async saveToSelectedFile() {
        try {
            const handle = await window.showSaveFilePicker({
                suggestedName: 'aru_database.sqlite',
                types: [{ description: 'SQLite Database', accept: { 'application/x-sqlite3': ['.sqlite', '.db'] } }]
            });
            await this.setFileHandle(handle);
            await this.save();
            return true;
        } catch (e) {
            console.warn("Save picker cancelled or failed", e);
            return false;
        }
    },

    async openFromFilePicker() {
        try {
            const [handle] = await window.showOpenFilePicker({
                types: [{ description: 'SQLite Database', accept: { 'application/x-sqlite3': ['.sqlite', '.db'] } }],
                multiple: false
            });

            // Executes heuristic analysis preventing accidental operational data loss during import sequences
            return await this.smartLoad(handle);
        } catch (e) {
            console.warn("Open picker cancelled or failed", e);
            return false;
        }
    },

    // Smartly compare file content with local DB to prevent overwriting newer data
    async smartLoad(handle) {
        let tempDB = null;
        try {
            const file = await handle.getFile();
            // Migrates external blob data to an isolated WebAssembly buffer layer
            const arrayBuffer = await file.arrayBuffer();
            const u8 = new Uint8Array(arrayBuffer);
            const tempSQL = this.SQL || await window.initSqlJs({ locateFile: file => `https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.8.0/${file}` });
            tempDB = new tempSQL.Database(u8);

            // Checks synchronization intervals validating operational safety constraints
            let fileTS = 0;
            let localTS = 0;

            try {
                const resF = tempDB.exec("SELECT value FROM settings WHERE key='last_save_ts'");
                if (resF.length && resF[0].values.length) fileTS = parseInt(resF[0].values[0][0]) || 0;
            } catch (e) { }

            try {
                const resL = this.exec("SELECT value FROM settings WHERE key='last_save_ts'");
                if (resL.length && resL[0].values.length) localTS = parseInt(resL[0].values[0][0]) || 0;
            } catch (e) { }

            console.log(`DB SmartLoad: LocalTS=${localTS}, FileTS=${fileTS}`);

            // 3. Decision Logic
            // If Local is significantly newer (> 1 sec), warn user
            if (localTS > fileTS + 1000) {
                const t = window.aruState?.translations || {};
                const msg = t.confirm_overwrite_stale || "⚠️ LOCAL DATA IS NEWER!\n\nYour browser cache has newer messages than the selected file.\nLoad file and LOSE local changes?\n\n(Cancel = Keep local data and sync it TO file)";

                const loadFile = await UI.confirm(msg);

                if (!loadFile) {
                    // Keep local, attach new handle and save current DB to it
                    console.log("DB: Keeping local data, overwriting stale file.");
                    try { tempDB.close(); } catch (_) {}
                    tempDB = null;
                    await this.setFileHandle(handle);
                    await this.save();
                    return true;
                }
            }

            // If we are here, we load the file (either it's newer, or user insisted)
            window.SyncEngine?.stop?.();
            window.RemoteStorage?.lock?.();
            const name = (file.name || 'import').replace(/[^a-z0-9\.\-_]/gi, '_');
            const key = `aru_db_file_${name}_${Date.now()}`;
            this.dbPath = key;
            this.handleKey = `aru_handle_${this.dbPath}`;
            localStorage.setItem('aru_active_db', key);

            if (this.db && this.db !== tempDB) {
                try { this.db.close(); } catch (_) {}
            }
            this.SQL = tempSQL; // Ensure we use the same SQL instance
            this._syncReady = false;
            this.db = tempDB;
            tempDB = null;
            this.migrateSchema(); // Forward migration for databases created by older app versions
            await this.setFileHandle(handle); // Update handle BEFORE saving so old disk file is never overwritten
            await this.save(); // Save the loaded data to IndexedDB and new handle
            return true;

        } catch (e) {
            if (tempDB) {
                try { tempDB.close(); } catch (_) {}
            }
            console.error("DB: smartLoad failed", e);
            const t = window.aruState?.translations || {};
            await UI.alert((t.alert_load_file_error || "Error loading file: ") + e.message);
            return false;
        }
    },

    // Loads a DB image from raw bytes (remote storage) with the same freshness guard as smartLoad.
    // force=true skips the guard (user explicitly chose "take remote").
    async smartLoadFromBytes(u8, { force = false } = {}) {
        const tempSQL = this.SQL || await window.initSqlJs({ locateFile: file => `https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.8.0/${file}` });
        const tempDB = new tempSQL.Database(u8);

        let fileTS = 0;
        let localTS = 0;
        try {
            const resF = tempDB.exec("SELECT value FROM settings WHERE key='last_save_ts'");
            if (resF.length && resF[0].values.length) fileTS = parseInt(resF[0].values[0][0]) || 0;
        } catch (e) { }
        try {
            const resL = this.exec("SELECT value FROM settings WHERE key='last_save_ts'");
            if (resL.length && resL[0].values.length) localTS = parseInt(resL[0].values[0][0]) || 0;
        } catch (e) { }

        if (!force && localTS > fileTS + 1000) {
            tempDB.close();
            return false;
        }

        if (this.db && this.db !== tempDB) {
            try { this.db.close(); } catch (_) {}
        }
        this.fileHandle = null;
        this.SQL = tempSQL;
        this._syncReady = false;
        this.db = tempDB;
        this.migrateSchema(); // Forward migration for databases created by older app versions
        await this.save();
        return true;
    },

    // Replaces the live database with the result of a three-way merge.
    // The merged image already went through the sync schema, so triggers are
    // ready; saving here must not schedule another cloud push (the engine owns it).
    // expectedSeq aborts the swap when a local write landed after the merge was
    // built, so in-flight rows are never dropped by the replaced image.
    async applySyncDatabase(newDb, bytes, { expectedSeq = null } = {}) {
        let db = newDb;
        if (!db) {
            if (!this.SQL) {
                this.SQL = await window.initSqlJs({ locateFile: file => `https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.8.0/${file}` });
            }
            db = new this.SQL.Database(bytes);
        }

        if (expectedSeq !== null && readDirtyState(this.db).seq !== expectedSeq) {
            try { db.close(); } catch (e) { }
            return false;
        }

        const previous = this.db;
        this._syncApplying = true;
        try {
            this.db = db;
            this._syncReady = false;
            try { ensureSyncSchema(this.db); } catch (e) { console.warn('DB.applySyncDatabase: schema ensure failed', e); }
            this._syncReady = true;
            await this.save();
        } finally {
            this._syncApplying = false;
        }

        if (previous && previous !== db) {
            try { previous.close(); } catch (e) { }
        }

        const st = window.aruState || {};
        try { st.userSettings = this.getSettings(); } catch (e) { }

        if (st.tabs) {
            const prevActive = (st.activeTabIndex >= 0 && st.activeTabIndex < st.tabs.length) ? st.tabs[st.activeTabIndex] : null;
            const alive = new Set(this.getChats().map(c => String(c.id)));
            st.tabs = st.tabs.filter(t => t.type === 'plugin' || t.isPrivate || alive.has(String(t.chatId)));
            if (prevActive && st.tabs.includes(prevActive)) {
                st.activeTabIndex = st.tabs.indexOf(prevActive);
            } else {
                st.activeTabIndex = st.tabs.length ? st.tabs.length - 1 : -1;
            }
            const activeTab = st.activeTabIndex >= 0 ? st.tabs[st.activeTabIndex] : null;
            st.currentChatId = (activeTab && activeTab.type !== 'plugin') ? activeTab.chatId : null;
        }

        if (window.app) {
            try { window.app.loadChatsList(); } catch (e) { }
            try { window.app.renderTabs?.(); } catch (e) { }
            // Reloading the open chat while any reply is still generating would
            // wipe the visible answer and look like the generation was interrupted.
            const generating = !!(st.tabs && st.tabs.some(t => t && t.isSending));
            const activeTab = (st.tabs && st.activeTabIndex >= 0) ? st.tabs[st.activeTabIndex] : null;
            if (activeTab && activeTab.type !== 'plugin' && !activeTab.isPrivate && st.currentChatId != null && !generating) {
                try { await window.app.loadChat(st.currentChatId); } catch (e) { }
            }
            try { window.app.updateSearchUI?.(); } catch (e) { }
        }

        try { window.dispatchEvent(new CustomEvent('aru-sync-applied')); } catch (e) { }
        return true;
    },

    // Replaces the current DB with remote bytes and refreshes the session UI
    async applyRemoteBytes(u8) {
        const ok = await this.smartLoadFromBytes(u8, { force: true });
        if (ok && window.app) {
            try { window.app.startSession(true); } catch (e) { console.warn('applyRemoteBytes: session refresh failed', e); }
        }
        return ok;
    },

    // One-shot reconciliation with the remote copy, honoring the remote_conflict setting
    async syncWithRemoteOnStart() {
        if (window.SyncEngine?.isEnabled?.()) return; // v2 has its own merge pass
        if (!window.RemoteStorage || !RemoteStorage.isUnlocked()) return;
        try {
            const settings = this.getSettings();
            const localTS = parseInt(settings.last_save_ts) || 0;
            const cmp = await RemoteStorage.compareWithRemote(localTS);

            if (cmp === 'equal' || cmp === 'unknown') return;

            if (cmp === 'local') {
                await RemoteStorage.pushNow(this.db.export());
                return;
            }

            // Remote is newer
            const mode = settings.remote_conflict || 'ask';
            if (mode === 'local') {
                await RemoteStorage.pushNow(this.db.export());
            } else if (mode === 'remote') {
                await this.applyRemoteBytes(await RemoteStorage.pullBytes());
            } else {
                const info = await RemoteStorage.getRemoteInfo();
                const choice = await RemoteStorage.showConflictDialog(info);
                if (choice === 'local') {
                    await RemoteStorage.pushNow(this.db.export());
                } else if (choice === 'remote') {
                    await this.applyRemoteBytes(await RemoteStorage.pullBytes());
                } else if (choice === 'copy') {
                    const bytes = await RemoteStorage.pullBytes();
                    const blob = new Blob([bytes], { type: 'application/x-sqlite3' });
                    const url = window.URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    document.body.appendChild(a);
                    a.href = url;
                    a.download = 'aru_remote_copy.sqlite';
                    a.onclick = () => {
                        setTimeout(() => {
                            document.body.removeChild(a);
                            window.URL.revokeObjectURL(url);
                        }, 1500);
                    };
                    a.click();
                }
            }
        } catch (e) {
            console.warn('DB.syncWithRemoteOnStart failed', e);
            window.app?.updateSyncStatus('cloud-error', e?.message || String(e || ''));
        }
    },

    // Handler for poll-detected external changes: asks unless the user configured an automatic rule
    async handleRemoteNewer(info) {
        if (window.SyncEngine?.isEnabled?.()) return; // v2 merges instead of replacing
        const settings = this.getSettings();
        const mode = settings.remote_conflict || 'ask';
        const t = window.aruState?.translations || {};
        try {
            if (mode === 'remote') {
                await this.applyRemoteBytes(await RemoteStorage.pullBytes());
            } else if (mode === 'local') {
                await RemoteStorage.pushNow(this.db.export());
            } else {
                const ok = await UI.confirm(t.remote_newer_confirm || 'The remote database copy was changed from another device. Download it now? (Cancel = keep local and upload)');
                if (ok) {
                    await this.applyRemoteBytes(await RemoteStorage.pullBytes());
                } else {
                    await RemoteStorage.pushNow(this.db.export());
                }
            }
        } catch (e) {
            console.warn('DB.handleRemoteNewer failed', e);
            window.app?.updateSyncStatus('cloud-error', e?.message || String(e || ''));
        }
    },

    async exportToFile(filenamePrefix = 'aru_backup') {
        if (!this.db) return;
        await this.save(); // Ensure latest is saved
        const data = this.db.export();
        const blob = new Blob([data], { type: 'application/x-sqlite3' });
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        document.body.appendChild(a);
        a.href = url;
        const name = filenamePrefix.replace(/[^a-z0-9]/gi, '_').toLowerCase();
        a.download = `${name}_${new Date().toISOString().slice(0, 10)}.sqlite`;
        a.onclick = () => {
            setTimeout(() => {
                document.body.removeChild(a);
                window.URL.revokeObjectURL(url);
            }, 1500);
        };
        a.click();
    },

    // Import from file input (Drag & Drop or Manual Import Modal)
    // Reads only the password hash from a candidate DB file, so the current
    // database is not replaced until the password has been verified.
    async readPasswordHashFromFile(file) {
        if (!this.SQL) await this.init();
        const data = new Uint8Array(await file.arrayBuffer());
        const probe = new this.SQL.Database(data);
        try {
            const res = probe.exec("SELECT value FROM settings WHERE key='db_password'");
            return (res.length && res[0].values.length) ? res[0].values[0][0] : null;
        } finally {
            probe.close();
        }
    },

    async importFromFile(file) {
        return new Promise((resolve, reject) => {
            const r = new FileReader();
            r.onerror = () => reject(r.error || new Error('Failed to read database file'));
            r.onload = async () => {
                try {
                    if (!this.SQL) await this.init();
                    const u8 = new Uint8Array(r.result);
                    if (!this._hasSqliteMagic(u8)) {
                        throw new Error('Invalid SQLite database file');
                    }
                    let nextDb = null;
                    try {
                        nextDb = new this.SQL.Database(u8);
                        nextDb.exec('SELECT 1');
                    } catch (probeErr) {
                        if (nextDb) {
                            try { nextDb.close(); } catch (_) {}
                        }
                        throw probeErr;
                    }

                    window.SyncEngine?.stop?.();
                    window.RemoteStorage?.lock?.();
                    if (this.db) {
                        try { this.db.close(); } catch (_) {}
                    }
                    this._syncReady = false;
                    this.db = nextDb;

                    // Reset File Handle on manual import as it breaks the link to previous file
                    this.fileHandle = null;
                    if (this.handleKey) await localforage.removeItem(this.handleKey);

                    this.migrateSchema(); // Forward migration for databases created by older app versions
                    await this.save();
                    try { window.dispatchEvent(new CustomEvent('aru-db-initialized', { detail: { status: 'loaded' } })); } catch (e) {}
                    resolve(true);
                } catch (e) {
                    reject(e);
                }
            };
            r.readAsArrayBuffer(file);
        });
    },

    // --- WebRTC Transfer Helpers ---

    _isProtectedTransferSetting(key) {
        if (!key) return true;
        const k = String(key);
        return TRANSFER_SECRET_SETTINGS.has(k) || LOCAL_ONLY_SETTINGS.has(k) || k.startsWith('sync_v2_');
    },

    _hasSqliteMagic(u8) {
        if (!(u8 instanceof Uint8Array) || u8.byteLength < 16) return false;
        const magic = [83, 81, 76, 105, 116, 101, 32, 102, 111, 114, 109, 97, 116, 32, 51, 0];
        for (let i = 0; i < 16; i++) {
            if (u8[i] !== magic[i]) return false;
        }
        return true;
    },

    _snapshotProtectedSettings() {
        if (!this.db || !this.tableExists('settings')) return [];
        return this.query("SELECT key, value FROM settings").filter(r => this._isProtectedTransferSetting(r.key));
    },

    _restoreProtectedSettings(rows) {
        if (!Array.isArray(rows) || !rows.length) return;
        for (const row of rows) {
            this.run("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", [row.key, row.value], false);
        }
    },

    _fitTables() {
        return [
            'fit_profiles', 'fit_daily_logs', 'fit_plans', 'fit_plan_days',
            'fit_workouts', 'fit_meals', 'fit_protocols', 'fit_health_logs',
            'fit_cycles', 'fit_cycle_logs', 'fit_intimacy_logs', 'fit_chat_messages'
        ];
    },

    _createSchemaInitializedTempDb() {
        const tempDb = new this.SQL.Database();
        const wrapper = {
            db: tempDb,
            run(sql, params = []) {
                tempDb.run(sql, params);
            },
            query(sql, params = []) {
                const stmt = tempDb.prepare(sql);
                try {
                    stmt.bind(params);
                    const rows = [];
                    while (stmt.step()) rows.push(stmt.getAsObject());
                    return rows;
                } finally {
                    stmt.free();
                }
            },
            tableExists: DBSchemaMethods.tableExists,
            hasColumn: DBSchemaMethods.hasColumn
        };
        DBSchemaMethods.initSchema.call(wrapper);
        DBSchemaMethods.migrateSchema.call(wrapper);
        return { tempDb, wrapper };
    },

    _insertDynamicRow(target, table, row, opts = {}) {
        if (!row || typeof row !== 'object' || !/^[a-z0-9_]+$/i.test(table)) return false;
        const cache = opts.colCache || {};
        if (!cache[table]) {
            const info = target.query(`PRAGMA table_info(${table})`);
            cache[table] = info.map(c => c.name);
        }
        const tableCols = cache[table];
        if (!tableCols || tableCols.length === 0) return false;
        const omit = opts.omitCols instanceof Set ? opts.omitCols : new Set(opts.omitCols || []);
        const overrides = opts.overrides || {};
        const useCols = [];
        const vals = [];
        for (const col of tableCols) {
            if (omit.has(col)) continue;
            const hasOverride = Object.prototype.hasOwnProperty.call(overrides, col);
            const hasRow = Object.prototype.hasOwnProperty.call(row, col);
            if (!hasOverride && !hasRow) continue;
            let val = hasOverride ? overrides[col] : row[col];
            if (col === 'uid' && !val) val = null;
            if (val === undefined) val = null;
            useCols.push(col);
            vals.push(val);
        }
        if (useCols.length === 0) return false;
        const sql = `INSERT INTO ${table} (${useCols.join(', ')}) VALUES (${useCols.map(() => '?').join(', ')})`;
        target.run(sql, vals, false);
        return true;
    },

    _mergeFitData(fitData) {
        if (!fitData || typeof fitData !== 'object') return;
        const colCache = {};
        const hasUid = (tbl) => this.hasColumn(tbl, 'uid');

        if (Array.isArray(fitData.fit_profiles) && fitData.fit_profiles.length && this.tableExists('fit_profiles')) {
            const inc = fitData.fit_profiles[0];
            const cur = this.query("SELECT * FROM fit_profiles WHERE id = 1 LIMIT 1");
            if (cur.length === 0) {
                this._insertDynamicRow(this, 'fit_profiles', inc, { omitCols: ['rev', 'rev_device'], overrides: { id: 1 }, colCache });
            } else {
                const merged = { ...cur[0] };
                for (const [k, v] of Object.entries(inc)) {
                    if (k === 'id' || k === 'uid' || k === 'rev' || k === 'rev_device') continue;
                    if ((merged[k] === null || merged[k] === '' || merged[k] === undefined || merged[k] === 0) && v !== null && v !== '' && v !== undefined) {
                        merged[k] = v;
                    }
                }
                this.saveFitProfile(merged, false);
            }
        }

        if (Array.isArray(fitData.fit_daily_logs) && this.tableExists('fit_daily_logs')) {
            for (const row of fitData.fit_daily_logs) {
                if (!row || !row.log_date) continue;
                const ex = this.query("SELECT * FROM fit_daily_logs WHERE log_date = ? LIMIT 1", [row.log_date]);
                if (ex.length === 0) {
                    this._insertDynamicRow(this, 'fit_daily_logs', row, { omitCols: ['id', 'rev', 'rev_device'], colCache });
                } else {
                    const local = ex[0];
                    const merged = { ...local };
                    const incNewer = String(row.updated_at || '') > String(local.updated_at || '');
                    for (const [k, v] of Object.entries(row)) {
                        if (k === 'id' || k === 'uid' || k === 'rev' || k === 'rev_device' || k === 'log_date') continue;
                        if (incNewer && v !== null && v !== '' && v !== undefined) merged[k] = v;
                        else if ((merged[k] === null || merged[k] === '' || merged[k] === undefined) && v !== null && v !== '' && v !== undefined) merged[k] = v;
                    }
                    this.saveFitDailyLog(merged, false);
                }
            }
        }

        const planIdMap = new Map();
        if (Array.isArray(fitData.fit_plans) && this.tableExists('fit_plans')) {
            for (const p of fitData.fit_plans) {
                let ex = [];
                if (p.uid && hasUid('fit_plans')) ex = this.query("SELECT id FROM fit_plans WHERE uid = ? LIMIT 1", [p.uid]);
                if (!ex.length) ex = this.query("SELECT id FROM fit_plans WHERE title = ? AND start_date = ? LIMIT 1", [p.title || '', p.start_date || '']);
                if (ex.length) { planIdMap.set(Number(p.id), ex[0].id); continue; }
                this._insertDynamicRow(this, 'fit_plans', p, { omitCols: ['id', 'rev', 'rev_device'], colCache });
                planIdMap.set(Number(p.id), this._lastInsertId('fit_plans'));
            }
        }

        const planDayIdMap = new Map();
        if (Array.isArray(fitData.fit_plan_days) && this.tableExists('fit_plan_days')) {
            for (const d of fitData.fit_plan_days) {
                const pid = planIdMap.get(Number(d.plan_id));
                if (pid === undefined) continue;
                let ex = [];
                if (d.uid && hasUid('fit_plan_days')) ex = this.query("SELECT id FROM fit_plan_days WHERE uid = ? LIMIT 1", [d.uid]);
                if (!ex.length) ex = this.query("SELECT id FROM fit_plan_days WHERE plan_id = ? AND week_index = ? AND weekday = ? AND title = ? LIMIT 1", [pid, d.week_index ?? 0, d.weekday ?? 1, d.title || '']);
                if (ex.length) { planDayIdMap.set(Number(d.id), ex[0].id); continue; }
                this._insertDynamicRow(this, 'fit_plan_days', d, { omitCols: ['id', 'rev', 'rev_device'], overrides: { plan_id: pid }, colCache });
                planDayIdMap.set(Number(d.id), this._lastInsertId('fit_plan_days'));
            }
        }

        if (Array.isArray(fitData.fit_workouts) && this.tableExists('fit_workouts')) {
            for (const w of fitData.fit_workouts) {
                if (!w || !w.log_date) continue;
                let ex = [];
                if (w.uid && hasUid('fit_workouts')) ex = this.query("SELECT id FROM fit_workouts WHERE uid = ? LIMIT 1", [w.uid]);
                if (!ex.length) ex = this.query("SELECT id FROM fit_workouts WHERE log_date = ? AND log_time = ? AND title = ? LIMIT 1", [w.log_date, w.log_time || '', w.title || '']);
                if (ex.length) continue;
                const mappedDayId = (w.plan_day_id !== undefined && w.plan_day_id !== null) ? (planDayIdMap.get(Number(w.plan_day_id)) ?? null) : null;
                this._insertDynamicRow(this, 'fit_workouts', w, { omitCols: ['id', 'rev', 'rev_device'], overrides: { plan_day_id: mappedDayId }, colCache });
            }
        }

        if (Array.isArray(fitData.fit_meals) && this.tableExists('fit_meals')) {
            for (const m of fitData.fit_meals) {
                if (!m || !m.log_date) continue;
                let ex = [];
                if (m.uid && hasUid('fit_meals')) ex = this.query("SELECT id FROM fit_meals WHERE uid = ? LIMIT 1", [m.uid]);
                if (!ex.length) ex = this.query("SELECT id FROM fit_meals WHERE log_date = ? AND meal_time = ? AND title = ? AND COALESCE(calories, -1) = COALESCE(?, -1) LIMIT 1", [m.log_date, m.meal_time || '', m.title || '', m.calories ?? null]);
                if (ex.length) continue;
                this._insertDynamicRow(this, 'fit_meals', m, { omitCols: ['id', 'rev', 'rev_device'], colCache });
            }
        }

        const protocolIdMap = new Map();
        if (Array.isArray(fitData.fit_protocols) && this.tableExists('fit_protocols')) {
            for (const pr of fitData.fit_protocols) {
                let ex = [];
                if (pr.uid && hasUid('fit_protocols')) ex = this.query("SELECT id FROM fit_protocols WHERE uid = ? LIMIT 1", [pr.uid]);
                if (!ex.length) ex = this.query("SELECT id FROM fit_protocols WHERE name = ? AND kind = ? LIMIT 1", [pr.name || '', pr.kind || 'medication']);
                if (ex.length) { protocolIdMap.set(Number(pr.id), ex[0].id); continue; }
                this._insertDynamicRow(this, 'fit_protocols', pr, { omitCols: ['id', 'rev', 'rev_device'], colCache });
                protocolIdMap.set(Number(pr.id), this._lastInsertId('fit_protocols'));
            }
        }

        if (Array.isArray(fitData.fit_health_logs) && this.tableExists('fit_health_logs')) {
            for (const h of fitData.fit_health_logs) {
                if (!h || !h.log_date) continue;
                let ex = [];
                if (h.uid && hasUid('fit_health_logs')) ex = this.query("SELECT id FROM fit_health_logs WHERE uid = ? LIMIT 1", [h.uid]);
                if (!ex.length) ex = this.query("SELECT id FROM fit_health_logs WHERE log_date = ? AND log_time = ? AND type = ? AND name = ? LIMIT 1", [h.log_date, h.log_time || '', h.type || 'measurement', h.name || '']);
                if (ex.length) continue;
                const mappedProtoId = (h.protocol_id !== undefined && h.protocol_id !== null) ? (protocolIdMap.get(Number(h.protocol_id)) ?? null) : null;
                this._insertDynamicRow(this, 'fit_health_logs', h, { omitCols: ['id', 'rev', 'rev_device'], overrides: { protocol_id: mappedProtoId }, colCache });
            }
        }

        if (Array.isArray(fitData.fit_cycles) && this.tableExists('fit_cycles')) {
            for (const c of fitData.fit_cycles) {
                if (!c || !c.start_date) continue;
                let ex = [];
                if (c.uid && hasUid('fit_cycles')) ex = this.query("SELECT id FROM fit_cycles WHERE uid = ? LIMIT 1", [c.uid]);
                if (!ex.length) ex = this.query("SELECT id FROM fit_cycles WHERE start_date = ? LIMIT 1", [c.start_date]);
                if (ex.length) continue;
                this._insertDynamicRow(this, 'fit_cycles', c, { omitCols: ['id', 'rev', 'rev_device'], colCache });
            }
        }

        if (Array.isArray(fitData.fit_cycle_logs) && this.tableExists('fit_cycle_logs')) {
            for (const cl of fitData.fit_cycle_logs) {
                if (!cl || !cl.log_date) continue;
                const ex = this.query("SELECT id FROM fit_cycle_logs WHERE log_date = ? LIMIT 1", [cl.log_date]);
                if (ex.length) {
                    this.run("UPDATE fit_cycle_logs SET flow = COALESCE(NULLIF(flow, ''), ?), note = COALESCE(NULLIF(note, ''), ?) WHERE id = ?", [cl.flow || '', cl.note || '', ex[0].id], false);
                    continue;
                }
                this._insertDynamicRow(this, 'fit_cycle_logs', cl, { omitCols: ['id', 'rev', 'rev_device'], colCache });
            }
        }

        if (Array.isArray(fitData.fit_intimacy_logs) && this.tableExists('fit_intimacy_logs')) {
            for (const il of fitData.fit_intimacy_logs) {
                if (!il || !il.log_date) continue;
                let ex = [];
                if (il.uid && hasUid('fit_intimacy_logs')) ex = this.query("SELECT id FROM fit_intimacy_logs WHERE uid = ? LIMIT 1", [il.uid]);
                if (!ex.length) ex = this.query("SELECT id FROM fit_intimacy_logs WHERE log_date = ? AND log_time = ? LIMIT 1", [il.log_date, il.log_time || '']);
                if (ex.length) continue;
                this._insertDynamicRow(this, 'fit_intimacy_logs', il, { omitCols: ['id', 'rev', 'rev_device'], colCache });
            }
        }

        if (Array.isArray(fitData.fit_chat_messages) && this.tableExists('fit_chat_messages')) {
            for (const fm of fitData.fit_chat_messages) {
                if (!fm || !fm.log_date) continue;
                let ex = [];
                if (fm.uid && hasUid('fit_chat_messages')) ex = this.query("SELECT id FROM fit_chat_messages WHERE uid = ? LIMIT 1", [fm.uid]);
                if (!ex.length) ex = this.query("SELECT id FROM fit_chat_messages WHERE log_date = ? AND role = ? AND content = ? LIMIT 1", [fm.log_date, fm.role || 'user', fm.content || '']);
                if (ex.length) continue;
                this._insertDynamicRow(this, 'fit_chat_messages', fm, { omitCols: ['id', 'rev', 'rev_device'], colCache });
            }
        }
    },

    /**
     * Extracts requested data as a plain object for transfer.
     * @param {string[]} types - Array of types: 'chats', 'memory', 'settings', 'artifacts', 'tasks', 'fit', 'skills', 'notes', 'full_db'
     * @param {Object} filters - Dictionary of item IDs to transfer map {chats: [], artifacts: [], tasks: []}
     */
    getExportData(types, filters = {}, options = {}) {
        if (!this.db) return null;
        const typeList = Array.isArray(types) ? types : [];
        const stripSecrets = options.stripSecrets !== false;
        const result = { version: '2.0', timestamp: Date.now(), data: {} };

        if (typeList.includes('full_db')) {
            const rawU8 = this.db.export();
            if (!stripSecrets) {
                result.data.full_db = rawU8;
                return result;
            }
            const clone = new this.SQL.Database(rawU8);
            try {
                const sRes = clone.exec("SELECT key FROM settings");
                const keys = (sRes && sRes[0] && sRes[0].values) ? sRes[0].values.map(v => v[0]) : [];
                for (const k of keys) {
                    if (this._isProtectedTransferSetting(k)) {
                        clone.run("DELETE FROM settings WHERE key = ?", [k]);
                    }
                }
                const tblExists = (name) => clone.exec("SELECT name FROM sqlite_master WHERE type='table' AND name=?", [name]).length > 0;
                if (tblExists('skills')) clone.run("UPDATE skills SET api_key = ''");
                if (tblExists('_local_fact_embeddings')) clone.run("DELETE FROM _local_fact_embeddings");
                if (tblExists('_local_memory_index')) clone.run("DELETE FROM _local_memory_index");
                result.data.full_db = clone.export();
            } finally {
                try { clone.close(); } catch (_) {}
            }
            return result;
        }

        const storageMap = new Map();
        const hasStorage = this.tableExists('artifact_storage');
        const addStorageRows = (rows) => {
            for (const r of rows || []) {
                if (r && r.scope_key) storageMap.set(`${r.scope_key}\0${r.key}`, r);
            }
        };

        if (typeList.includes('chats')) {
            if (filters.chats && Array.isArray(filters.chats)) {
                if (filters.chats.length === 0) {
                    result.data.chats = [];
                    result.data.messages = [];
                    result.data.folders = [];
                    result.data.sections = [];
                    result.data.chapters = [];
                    result.data.chat_artifacts = [];
                } else {
                    const chatIds = filters.chats;
                    const ph = chatIds.map(() => '?').join(',');
                    result.data.chats = this.query(`SELECT * FROM chats WHERE id IN (${ph})`, chatIds);
                    result.data.messages = this.query(`SELECT * FROM messages WHERE chat_id IN (${ph})`, chatIds);
                    result.data.folders = this.tableExists('folders') ? this.query("SELECT * FROM folders") : [];
                    result.data.sections = this.tableExists('chat_sections') ? this.query(`SELECT * FROM chat_sections WHERE chat_id IN (${ph})`, chatIds) : [];
                    result.data.chapters = this.tableExists('chat_chapters') ? this.query(`SELECT * FROM chat_chapters WHERE chat_id IN (${ph})`, chatIds) : [];
                    result.data.chat_artifacts = this.tableExists('chat_artifacts') ? this.query(`SELECT * FROM chat_artifacts WHERE chat_id IN (${ph})`, chatIds) : [];
                    if (hasStorage) {
                        const escLike = (v) => String(v).replace(/[\\%_]/g, '\\$&');
                        for (const cid of chatIds) {
                            const uid = this.getChatUid(cid);
                            addStorageRows(this.query(
                                "SELECT scope_key, key, value, updated_at FROM artifact_storage WHERE scope_key LIKE ? ESCAPE '\\' OR scope_key LIKE ? ESCAPE '\\'",
                                [`chat:${escLike(uid)}:%`, `chat:id:${escLike(cid)}:%`]
                            ));
                        }
                    }
                }
            } else {
                result.data.chats = this.query("SELECT * FROM chats");
                result.data.messages = this.query("SELECT * FROM messages");
                result.data.folders = this.tableExists('folders') ? this.query("SELECT * FROM folders") : [];
                result.data.sections = this.tableExists('chat_sections') ? this.query("SELECT * FROM chat_sections") : [];
                result.data.chapters = this.tableExists('chat_chapters') ? this.query("SELECT * FROM chat_chapters") : [];
                result.data.chat_artifacts = this.tableExists('chat_artifacts') ? this.query("SELECT * FROM chat_artifacts") : [];
                if (hasStorage) {
                    addStorageRows(this.query("SELECT scope_key, key, value, updated_at FROM artifact_storage WHERE scope_key LIKE 'chat:%'"));
                }
            }
        }

        if (typeList.includes('memory')) {
            result.data.memory = this.query("SELECT * FROM memory_facts").map(r => ({ ...r, embedding: '' }));
            result.data.personality = this.query("SELECT * FROM personality_state");
        }

        if (typeList.includes('settings')) {
            let settingsRows = this.query("SELECT * FROM settings");
            // P2P transfer never carries credentials or device-local flags to another device.
            if (stripSecrets) {
                settingsRows = settingsRows.filter(row => !this._isProtectedTransferSetting(row.key));
            }
            result.data.settings = settingsRows;
        }

        if (typeList.includes('artifacts')) {
            if (filters.artifacts && Array.isArray(filters.artifacts)) {
                if (filters.artifacts.length === 0) {
                    result.data.artifacts = [];
                } else {
                    const artIds = filters.artifacts;
                    const ph = artIds.map(() => '?').join(',');
                    result.data.artifacts = this.query(`SELECT * FROM modules_data WHERE type != 'plugin' AND id IN (${ph})`, artIds);
                }
            } else {
                result.data.artifacts = this.query("SELECT * FROM modules_data WHERE type != 'plugin'");
            }
            if (hasStorage && Array.isArray(result.data.artifacts)) {
                for (const a of result.data.artifacts) {
                    const scopeKey = this.getArtifactScopeKey({ source: 'module', type: a.type, title: a.name });
                    if (scopeKey) {
                        addStorageRows(this.query("SELECT scope_key, key, value, updated_at FROM artifact_storage WHERE scope_key = ?", [scopeKey]));
                    }
                }
            }
        }

        if (typeList.includes('tasks')) {
            const rows = this.query("SELECT * FROM modules_data WHERE type = 'plugin' AND name = 'task' LIMIT 1");
            if (rows && rows.length > 0) {
                const taskRow = { ...rows[0] };
                if (filters.tasks && Array.isArray(filters.tasks)) {
                    if (filters.tasks.length === 0) {
                        result.data.tasks = [];
                    } else {
                        try {
                            const wanted = new Set(filters.tasks.map(String));
                            const parsed = JSON.parse(taskRow.content);
                            if (parsed && parsed.projects) {
                                parsed.projects = parsed.projects.filter(p => wanted.has(String(p.id)));
                                taskRow.content = JSON.stringify(parsed);
                            }
                            result.data.tasks = [taskRow];
                        } catch (e) { result.data.tasks = []; }
                    }
                } else {
                    result.data.tasks = [taskRow];
                }
            } else {
                result.data.tasks = [];
            }
        }

        if (typeList.includes('fit')) {
            result.data.fit = {};
            for (const tbl of this._fitTables()) {
                if (this.tableExists(tbl)) {
                    result.data.fit[tbl] = this.query(`SELECT * FROM ${tbl}`);
                }
            }
        }

        if (typeList.includes('skills')) {
            const rawSkills = this.tableExists('skills') ? this.query("SELECT * FROM skills") : [];
            result.data.skills = stripSecrets ? rawSkills.map(s => ({ ...s, api_key: '' })) : rawSkills;
            result.data.skill_projects = this.tableExists('skill_projects') ? this.query("SELECT * FROM skill_projects") : [];
            result.data.skill_project_items = this.tableExists('skill_project_items') ? this.query("SELECT * FROM skill_project_items") : [];
            result.data.skill_pipeline_steps = this.tableExists('skill_pipeline_steps') ? this.query("SELECT * FROM skill_pipeline_steps") : [];
            result.data.skill_runs = this.tableExists('skill_runs') ? this.query("SELECT * FROM skill_runs") : [];
            result.data.skill_run_steps = this.tableExists('skill_run_steps') ? this.query("SELECT * FROM skill_run_steps") : [];
            result.data.skill_artifacts = this.tableExists('skill_artifacts') ? this.query("SELECT * FROM skill_artifacts") : [];
            result.data.skill_project_messages = this.tableExists('skill_project_messages') ? this.query("SELECT * FROM skill_project_messages") : [];
            if (hasStorage) {
                addStorageRows(this.query("SELECT scope_key, key, value, updated_at FROM artifact_storage WHERE scope_key LIKE 'skill:%'"));
            }
        }

        if (typeList.includes('notes')) {
            result.data.notes = this.tableExists('desktop_notes') ? this.query("SELECT * FROM desktop_notes") : [];
        }

        if (storageMap.size > 0) {
            result.data.artifact_storage = Array.from(storageMap.values());
        }

        return result;
    },

    async applyTransferData(dataU8, mode, isFullDb) {
        if (!dataU8 || !dataU8.length) throw new Error('Empty transfer data');
        if (!this.SQL) await this.init();

        if (isFullDb && !this._hasSqliteMagic(dataU8)) {
            throw new Error('Invalid SQLite database file');
        }

        // 1. Separate Mode: Download as a new SQLite file
        if (mode === 'separate') {
            let exportU8;
            if (isFullDb) {
                exportU8 = dataU8;
            } else {
                const dataStr = new TextDecoder().decode(dataU8);
                const imported = JSON.parse(dataStr);
                const data = (imported && imported.data && typeof imported.data === 'object') ? imported.data : {};
                const { tempDb, wrapper } = this._createSchemaInitializedTempDb();
                try {
                    const colCache = {};
                    const omitSync = ['rev', 'rev_device'];
                    if (Array.isArray(data.chats)) {
                        for (const f of data.folders || []) this._insertDynamicRow(wrapper, 'folders', f, { omitCols: omitSync, colCache });
                        for (const chat of data.chats) this._insertDynamicRow(wrapper, 'chats', chat, { omitCols: omitSync, colCache });
                        for (const m of data.messages || []) this._insertDynamicRow(wrapper, 'messages', m, { omitCols: omitSync, colCache });
                        for (const s of data.sections || []) this._insertDynamicRow(wrapper, 'chat_sections', s, { omitCols: omitSync, colCache });
                        for (const c of data.chapters || []) this._insertDynamicRow(wrapper, 'chat_chapters', c, { omitCols: omitSync, colCache });
                        for (const a of data.chat_artifacts || []) this._insertDynamicRow(wrapper, 'chat_artifacts', a, { omitCols: omitSync, colCache });
                    }
                    if (Array.isArray(data.settings)) {
                        for (const s of data.settings) {
                            if (this._isProtectedTransferSetting(s.key)) continue;
                            wrapper.run("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", [s.key, s.value ?? '']);
                        }
                    }
                    if (Array.isArray(data.personality)) {
                        for (const p of data.personality) this._insertDynamicRow(wrapper, 'personality_state', p, { omitCols: ['id', 'rev', 'rev_device'], colCache });
                    }
                    if (Array.isArray(data.memory)) {
                        for (const m of data.memory) this._insertDynamicRow(wrapper, 'memory_facts', { ...m, embedding: '' }, { omitCols: omitSync, colCache });
                    }
                    if (Array.isArray(data.artifacts)) {
                        for (const a of data.artifacts) this._insertDynamicRow(wrapper, 'modules_data', a, { omitCols: ['id', 'rev', 'rev_device'], colCache });
                    }
                    if (Array.isArray(data.tasks)) {
                        for (const t of data.tasks) this._insertDynamicRow(wrapper, 'modules_data', t, { omitCols: ['id', 'rev', 'rev_device'], colCache });
                    }
                    if (data.fit && typeof data.fit === 'object') {
                        for (const tbl of this._fitTables()) {
                            if (Array.isArray(data.fit[tbl]) && wrapper.tableExists(tbl)) {
                                for (const row of data.fit[tbl]) this._insertDynamicRow(wrapper, tbl, row, { omitCols: omitSync, colCache });
                            }
                        }
                    }
                    if (Array.isArray(data.skills)) {
                        this._insertSkillDataRaw(tempDb, data);
                    }
                    if (Array.isArray(data.notes) && wrapper.tableExists('desktop_notes')) {
                        for (const n of data.notes) this._insertDynamicRow(wrapper, 'desktop_notes', n, { omitCols: omitSync, colCache });
                    }
                    if (Array.isArray(data.artifact_storage) && wrapper.tableExists('artifact_storage')) {
                        for (const st of data.artifact_storage) {
                            if (!st || !st.scope_key) continue;
                            wrapper.run(
                                "INSERT INTO artifact_storage (scope_key, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(scope_key, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                                [st.scope_key, String(st.key ?? ''), st.value ?? '', st.updated_at || null]
                            );
                        }
                    }
                    exportU8 = tempDb.export();
                } finally {
                    try { tempDb.close(); } catch (_) {}
                }
            }

            const blob = new Blob([exportU8], { type: 'application/x-sqlite3' });
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            document.body.appendChild(a);
            a.href = url;
            const prefix = isFullDb ? 'full' : 'partial';
            a.download = `aru_transfer_${prefix}_${Date.now()}.sqlite`;
            a.onclick = () => {
                setTimeout(() => {
                    document.body.removeChild(a);
                    window.URL.revokeObjectURL(url);
                }, 1500);
            };
            a.click();
            return 'downloaded';
        }

        // 2. Overwrite Mode for Full DB
        if (mode === 'overwrite' && isFullDb) {
            const preserved = this._snapshotProtectedSettings();
            const blob = new Blob([dataU8], { type: 'application/x-sqlite3' });
            const file = new File([blob], `transfer_${Date.now()}.sqlite`);
            await this.importFromFile(file);
            if (preserved.length > 0) {
                this._restoreProtectedSettings(preserved);
            }
            if (this.tableExists('_local_fact_embeddings')) this.run("DELETE FROM _local_fact_embeddings", [], false);
            if (this.tableExists('_local_memory_index')) this.run("DELETE FROM _local_memory_index", [], false);
            await this.save();
            return true;
        }

        // 3. Merge or Overwrite Mode for Partial Data
        try {
            const dataStr = new TextDecoder().decode(dataU8);
            const imported = JSON.parse(dataStr);
            if (!imported || !imported.data || typeof imported.data !== 'object') {
                throw new Error('Malformed transfer payload');
            }
            const data = imported.data;
            const preservedSettings = this._snapshotProtectedSettings();
            const colCache = {};
            const omitSync = ['rev', 'rev_device'];
            const hasUid = (tbl) => this.hasColumn(tbl, 'uid');
            const chatIdMap = new Map();

            this.db.run('BEGIN TRANSACTION');
            try {
                if (mode === 'overwrite') {
                    if (Array.isArray(data.chats)) {
                        this.run("DELETE FROM messages", [], false);
                        this.run("DELETE FROM chat_chapters", [], false);
                        this.run("DELETE FROM chat_sections", [], false);
                        this.run("DELETE FROM chat_artifacts", [], false);
                        this.run("DELETE FROM chats", [], false);
                        if (this.tableExists('_local_memory_index')) this.run("DELETE FROM _local_memory_index", [], false);
                        if (Array.isArray(data.folders)) {
                            this.run("DELETE FROM folders", [], false);
                            for (const f of data.folders) this._insertDynamicRow(this, 'folders', f, { omitCols: omitSync, colCache });
                        }
                        for (const chat of data.chats) this._insertDynamicRow(this, 'chats', chat, { omitCols: omitSync, colCache });
                        for (const m of data.messages || []) this._insertDynamicRow(this, 'messages', m, { omitCols: omitSync, colCache });
                        for (const s of data.sections || []) this._insertDynamicRow(this, 'chat_sections', s, { omitCols: omitSync, colCache });
                        for (const c of data.chapters || []) this._insertDynamicRow(this, 'chat_chapters', c, { omitCols: omitSync, colCache });
                        for (const a of data.chat_artifacts || []) this._insertDynamicRow(this, 'chat_artifacts', a, { omitCols: omitSync, colCache });
                    }
                    if (Array.isArray(data.settings)) {
                        this.run("DELETE FROM settings", [], false);
                        for (const s of data.settings) {
                            if (this._isProtectedTransferSetting(s.key)) continue;
                            this.run("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", [s.key, s.value], false);
                        }
                        this._restoreProtectedSettings(preservedSettings);
                    }
                    if (Array.isArray(data.personality)) {
                        this.run("DELETE FROM personality_state", [], false);
                        for (const p of data.personality) this._insertDynamicRow(this, 'personality_state', p, { omitCols: ['id', 'rev', 'rev_device'], colCache });
                    }
                    if (Array.isArray(data.memory)) {
                        this.run("DELETE FROM memory_facts", [], false);
                        if (this.tableExists('_local_fact_embeddings')) this.run("DELETE FROM _local_fact_embeddings", [], false);
                        for (const m of data.memory) this._insertDynamicRow(this, 'memory_facts', { ...m, embedding: '' }, { omitCols: omitSync, colCache });
                    }
                    if (Array.isArray(data.artifacts)) {
                        this.run("DELETE FROM modules_data WHERE type != 'plugin'", [], false);
                        for (const a of data.artifacts) this._insertDynamicRow(this, 'modules_data', a, { omitCols: ['id', 'rev', 'rev_device'], colCache });
                    }
                    if (Array.isArray(data.tasks)) {
                        this.run("DELETE FROM modules_data WHERE type = 'plugin' AND name = 'task'", [], false);
                        for (const t of data.tasks) this._insertDynamicRow(this, 'modules_data', t, { omitCols: ['id', 'rev', 'rev_device'], colCache });
                    }
                    if (data.fit && typeof data.fit === 'object') {
                        for (const tbl of this._fitTables()) {
                            if (Array.isArray(data.fit[tbl]) && this.tableExists(tbl)) {
                                this.run(`DELETE FROM ${tbl}`, [], false);
                                for (const row of data.fit[tbl]) this._insertDynamicRow(this, tbl, row, { omitCols: omitSync, colCache });
                            }
                        }
                    }
                    if (Array.isArray(data.skills)) {
                        this.run("DELETE FROM skill_run_steps", [], false);
                        this.run("DELETE FROM skill_runs", [], false);
                        this.run("DELETE FROM skill_pipeline_steps", [], false);
                        this.run("DELETE FROM skill_project_items", [], false);
                        if (this.tableExists('skill_artifacts')) this.run("DELETE FROM skill_artifacts", [], false);
                        if (this.tableExists('skill_project_messages')) this.run("DELETE FROM skill_project_messages", [], false);
                        this.run("DELETE FROM skill_projects", [], false);
                        this.run("DELETE FROM skills", [], false);
                        this._insertSkillDataRaw(this, data);
                    }
                    if (Array.isArray(data.notes) && this.tableExists('desktop_notes')) {
                        this.run("DELETE FROM desktop_notes", [], false);
                        for (const n of data.notes) this._insertDynamicRow(this, 'desktop_notes', n, { omitCols: omitSync, colCache });
                    }
                } else if (mode === 'merge') {
                    const folderIdMap = new Map();
                    if (Array.isArray(data.folders) && this.tableExists('folders')) {
                        const foldersHasUid = hasUid('folders');
                        for (const f of data.folders) {
                            let ex = [];
                            if (f.uid && foldersHasUid) ex = this.query("SELECT id FROM folders WHERE uid = ? LIMIT 1", [f.uid]);
                            if (!ex.length && f.title) ex = this.query("SELECT id FROM folders WHERE LOWER(TRIM(title)) = LOWER(TRIM(?)) LIMIT 1", [f.title]);
                            if (ex.length) {
                                folderIdMap.set(String(f.id), ex[0].id);
                            } else {
                                this._insertDynamicRow(this, 'folders', f, { omitCols: ['id', 'rev', 'rev_device'], colCache });
                                folderIdMap.set(String(f.id), this._lastInsertId('folders'));
                            }
                        }
                    }
                    if (Array.isArray(data.chats)) {
                        const chatsHasUid = hasUid('chats');
                        const msgsHasUid = hasUid('messages');
                        const secsHasUid = hasUid('chat_sections');
                        const chapsHasUid = hasUid('chat_chapters');
                        for (const chat of data.chats) {
                            const oldId = chat.id;
                            const mappedFolder = (chat.folder_id !== undefined && chat.folder_id !== null)
                                ? (folderIdMap.get(String(chat.folder_id)) ?? null)
                                : null;
                            let newId = null;
                            let exChat = [];
                            if (chat.uid && chatsHasUid) exChat = this.query("SELECT id, summary, summary_msg_count, updated_at FROM chats WHERE uid = ? LIMIT 1", [chat.uid]);
                            if (exChat.length) {
                                newId = exChat[0].id;
                                if (chat.summary && (!exChat[0].summary || String(chat.updated_at || '') > String(exChat[0].updated_at || ''))) {
                                    this.run("UPDATE chats SET summary = ?, summary_msg_count = ? WHERE id = ?", [chat.summary, Number(chat.summary_msg_count || 0), newId], false);
                                }
                            } else {
                                this._insertDynamicRow(this, 'chats', chat, { omitCols: ['id', 'rev', 'rev_device'], overrides: { folder_id: mappedFolder }, colCache });
                                newId = this._lastInsertId('chats');
                            }
                            if (oldId !== undefined && oldId !== null && newId !== null) {
                                chatIdMap.set(String(oldId), newId);
                            }

                            const messages = (data.messages || []).filter(m => String(m.chat_id) === String(oldId));
                            const msgIdMap = {};
                            for (const m of messages) {
                                let newMsgId = null;
                                if (m.uid && msgsHasUid) {
                                    const exMsg = this.query("SELECT id, reaction FROM messages WHERE chat_id = ? AND uid = ? LIMIT 1", [newId, m.uid]);
                                    if (exMsg.length) {
                                        newMsgId = exMsg[0].id;
                                        if (m.reaction && !exMsg[0].reaction) {
                                            this.run("UPDATE messages SET reaction = ? WHERE id = ?", [m.reaction, newMsgId], false);
                                        }
                                    }
                                }
                                if (newMsgId === null) {
                                    this._insertDynamicRow(this, 'messages', m, { omitCols: ['id', 'rev', 'rev_device'], overrides: { chat_id: newId }, colCache });
                                    newMsgId = this._lastInsertId('messages');
                                }
                                if (m.id !== undefined && m.id !== null && newMsgId !== null) {
                                    msgIdMap[String(m.id)] = newMsgId;
                                }
                            }

                            const sections = (data.sections || []).filter(s => String(s.chat_id) === String(oldId));
                            const sectionMap = {};
                            for (const s of sections) {
                                let newSecId = null;
                                if (s.uid && secsHasUid) {
                                    const exSec = this.query("SELECT id FROM chat_sections WHERE chat_id = ? AND uid = ? LIMIT 1", [newId, s.uid]);
                                    if (exSec.length) newSecId = exSec[0].id;
                                }
                                if (newSecId === null && s.title) {
                                    const exSec = this.query("SELECT id FROM chat_sections WHERE chat_id = ? AND title = ? LIMIT 1", [newId, s.title]);
                                    if (exSec.length) newSecId = exSec[0].id;
                                }
                                if (newSecId === null) {
                                    this._insertDynamicRow(this, 'chat_sections', s, { omitCols: ['id', 'rev', 'rev_device'], overrides: { chat_id: newId }, colCache });
                                    newSecId = this._lastInsertId('chat_sections');
                                }
                                sectionMap[String(s.id)] = newSecId;
                            }

                            const chapters = (data.chapters || []).filter(c => String(c.chat_id) === String(oldId));
                            for (const c of chapters) {
                                const mappedSection = (c.section_id !== undefined && c.section_id !== null && sectionMap[String(c.section_id)] !== undefined) ? sectionMap[String(c.section_id)] : null;
                                const mappedAnchor = (c.anchor_message_id !== undefined && c.anchor_message_id !== null) ? (msgIdMap[String(c.anchor_message_id)] ?? null) : null;
                                if (c.uid && chapsHasUid) {
                                    const exChap = this.query("SELECT id FROM chat_chapters WHERE chat_id = ? AND uid = ? LIMIT 1", [newId, c.uid]);
                                    if (exChap.length) continue;
                                } else {
                                    const exChap = this.query("SELECT id FROM chat_chapters WHERE chat_id = ? AND title = ? AND COALESCE(anchor_message_id, -1) = COALESCE(?, -1) LIMIT 1", [newId, c.title || '', mappedAnchor]);
                                    if (exChap.length) continue;
                                }
                                this._insertDynamicRow(this, 'chat_chapters', c, {
                                    omitCols: ['id', 'rev', 'rev_device'],
                                    overrides: { chat_id: newId, section_id: mappedSection, anchor_message_id: mappedAnchor },
                                    colCache
                                });
                            }

                            const artifacts = (data.chat_artifacts || []).filter(a => String(a.chat_id) === String(oldId));
                            for (const a of artifacts) {
                                const exArt = this.query("SELECT id, updated_at FROM chat_artifacts WHERE chat_id = ? AND title = ? LIMIT 1", [newId, a.title || '']);
                                if (exArt.length) {
                                    if (String(a.updated_at || '') > String(exArt[0].updated_at || '')) {
                                        this.run("UPDATE chat_artifacts SET type = ?, code = ?, updated_at = ? WHERE id = ?", [a.type || '', a.code || '', a.updated_at || null, exArt[0].id], false);
                                    }
                                    continue;
                                }
                                this._insertDynamicRow(this, 'chat_artifacts', a, { omitCols: ['id', 'rev', 'rev_device'], overrides: { chat_id: newId }, colCache });
                            }
                        }
                    }
                    if (Array.isArray(data.settings)) {
                        for (const s of data.settings) {
                            if (this._isProtectedTransferSetting(s.key)) continue;
                            this.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [s.key, s.value], false);
                        }
                    }
                    if (Array.isArray(data.personality)) {
                        for (const p of data.personality) this.run("INSERT INTO personality_state (key, mood, sarcasm, humor, affinity, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET mood = excluded.mood, sarcasm = excluded.sarcasm, humor = excluded.humor, affinity = excluded.affinity, updated_at = excluded.updated_at", [p.key, p.mood, p.sarcasm, p.humor, p.affinity, p.updated_at], false);
                    }
                    if (Array.isArray(data.memory)) {
                        const memHasUid = hasUid('memory_facts');
                        for (const m of data.memory) {
                            const normContent = String(m.content || '').trim();
                            if (!normContent) continue;
                            let ex = [];
                            if (m.uid && memHasUid) ex = this.query("SELECT id, updated_at FROM memory_facts WHERE uid = ? LIMIT 1", [m.uid]);
                            if (!ex.length) ex = this.query("SELECT id, updated_at FROM memory_facts WHERE LOWER(TRIM(content)) = LOWER(?) LIMIT 1", [normContent]);
                            if (ex.length) {
                                if (String(m.updated_at || '') > String(ex[0].updated_at || '')) {
                                    this.run("UPDATE memory_facts SET content = ?, category = ?, updated_at = ? WHERE id = ?", [normContent, m.category || '', m.updated_at || '', ex[0].id], false);
                                }
                                continue;
                            }
                            this._insertDynamicRow(this, 'memory_facts', { ...m, embedding: '' }, { omitCols: ['id', 'rev', 'rev_device'], colCache });
                        }
                    }
                    if (Array.isArray(data.artifacts)) {
                        const modHasUid = hasUid('modules_data');
                        for (const a of data.artifacts) {
                            let ex = [];
                            if (a.uid && modHasUid) ex = this.query("SELECT id FROM modules_data WHERE uid = ? LIMIT 1", [a.uid]);
                            if (ex.length) {
                                this.run("UPDATE modules_data SET type = ?, name = ?, content = ?, tags = ? WHERE id = ?", [a.type || '', a.name || '', a.content || '', a.tags || '', ex[0].id], false);
                                continue;
                            }
                            const dup = this.query("SELECT id FROM modules_data WHERE type = ? AND name = ? AND content = ? LIMIT 1", [a.type || '', a.name || '', a.content || '']);
                            if (dup.length) continue;
                            this._insertDynamicRow(this, 'modules_data', a, { omitCols: ['id', 'rev', 'rev_device'], colCache });
                        }
                    }
                    if (Array.isArray(data.tasks)) {
                        for (const t of data.tasks) {
                            const existing = this.query("SELECT id, content FROM modules_data WHERE name = 'task' AND type = 'plugin' LIMIT 1");
                            if (existing.length === 0) {
                                this._insertDynamicRow(this, 'modules_data', t, { omitCols: ['id', 'rev', 'rev_device'], colCache });
                            } else {
                                try {
                                    const newParsed = JSON.parse(t.content);
                                    const oldParsed = JSON.parse(existing[0].content);
                                    if (newParsed && newParsed.projects) {
                                        if (!oldParsed.projects) oldParsed.projects = [];
                                        for (const np of newParsed.projects) {
                                            const idx = oldParsed.projects.findIndex(op => String(op.id) === String(np.id));
                                            if (idx !== -1) oldParsed.projects[idx] = np;
                                            else oldParsed.projects.push(np);
                                        }
                                        this.run("UPDATE modules_data SET content = ? WHERE id = ?", [JSON.stringify(oldParsed), existing[0].id], false);
                                    }
                                } catch (e) {}
                            }
                        }
                    }
                    if (data.fit && typeof data.fit === 'object') {
                        this._mergeFitData(data.fit);
                    }
                    if (Array.isArray(data.skills)) {
                        this._mergeSkillData(data);
                    }
                    if (Array.isArray(data.notes) && this.tableExists('desktop_notes')) {
                        const notesHasUid = hasUid('desktop_notes');
                        for (const n of data.notes) {
                            let ex = [];
                            if (n.uid && notesHasUid) ex = this.query("SELECT id, updated_at FROM desktop_notes WHERE uid = ? LIMIT 1", [n.uid]);
                            if (!ex.length) ex = this.query("SELECT id, updated_at FROM desktop_notes WHERE title = ? AND created_at = ? LIMIT 1", [n.title || '', n.created_at || '']);
                            if (ex.length) {
                                if (String(n.updated_at || '') > String(ex[0].updated_at || '')) {
                                    this.run("UPDATE desktop_notes SET title = ?, content = ?, updated_at = ? WHERE id = ?", [n.title || '', n.content || '', n.updated_at || '', ex[0].id], false);
                                }
                                continue;
                            }
                            this._insertDynamicRow(this, 'desktop_notes', n, { omitCols: ['id', 'rev', 'rev_device'], colCache });
                        }
                    }
                }

                if (Array.isArray(data.artifact_storage) && this.tableExists('artifact_storage')) {
                    for (const st of data.artifact_storage) {
                        if (!st || !st.scope_key) continue;
                        let scopeKey = String(st.scope_key);
                        if (mode === 'merge' && scopeKey.startsWith('chat:id:')) {
                            const m = scopeKey.match(/^chat:id:(\d+):(.*)$/);
                            if (m && chatIdMap.has(m[1])) {
                                const newChatId = chatIdMap.get(m[1]);
                                scopeKey = `chat:${this.getChatUid(newChatId)}:${m[2]}`;
                            }
                        }
                        this.run(
                            "INSERT INTO artifact_storage (scope_key, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(scope_key, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                            [scopeKey, String(st.key ?? ''), st.value ?? '', st.updated_at || null],
                            false
                        );
                    }
                }

                this.db.run('COMMIT');
            } catch (txErr) {
                try { this.db.run('ROLLBACK'); } catch (_) {}
                throw txErr;
            }

            await this.save();
            try {
                if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
                    window.dispatchEvent(new CustomEvent('aru-sync-applied', { detail: { source: 'webrtc' } }));
                }
            } catch (_) {}
            return true;
        } catch (e) {
            console.error("applyTransferData partial failed:", e);
            throw e;
        }
    }
};

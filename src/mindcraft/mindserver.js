import { Server } from 'socket.io';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import * as mindcraft from './mindcraft.js';
import { readFileSync, existsSync, appendFileSync } from 'fs';
import { spawn } from 'child_process';
import { settings } from 'cluster';
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Mindserver is:
// - central hub for communication between all agent processes
// - api to control from other languages and remote users 
// - host for webapp

let io;
let server;
const agent_connections = {};
const agent_listeners = [];
let activeArchitectJob = null;
let activeRunLogPath = null;

const settings_spec = JSON.parse(readFileSync(path.join(__dirname, 'public/settings_spec.json'), 'utf8'));

class AgentConnection {
    constructor(settings, viewer_port) {
        this.socket = null;
        this.settings = settings;
        this.in_game = false;
        this.full_state = null;
        this.viewer_port = viewer_port;
    }
    setSettings(settings) {
        this.settings = settings;
    }
}

export function registerAgent(settings, viewer_port) {
    let agentConnection = new AgentConnection(settings, viewer_port);
    agent_connections[settings.profile.name] = agentConnection;
}

export function logoutAgent(agentName) {
    if (agent_connections[agentName]) {
        agent_connections[agentName].in_game = false;
        agentsStatusUpdate();
    }
}

// Initialize the server
export function createMindServer(host_public = false, port = 8080) {
    const app = express();
    server = http.createServer(app);
    io = new Server(server);

    // Serve static files
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    app.use(express.static(path.join(__dirname, 'public')));

    // Texture proxy: resolve item/block textures using minecraft-assets with version fallback
    app.get('/assets/item/:agent/:name.png', async (req, res) => {
        try {
            const agentName = req.params.agent;
            const rawName = req.params.name;
            const itemName = String(rawName).toLowerCase();
            const conn = agent_connections[agentName];
            const preferred = conn?.settings?.minecraft_version;
            const candidates = [];
            if (preferred && preferred !== 'auto') candidates.push(preferred);
            candidates.push('1.21.8');

            // Lazy import to avoid ESM/CJS conflicts
            const mod = await import('minecraft-assets');
            const mcAssetsFactory = mod.default || mod;

            for (const ver of candidates) {
                try {
                    const assets = mcAssetsFactory(ver);
                    // Prefer items path first, then blocks
                    const item = assets.items[itemName];
                    const block = assets.blocks[itemName];
                    const tex = assets.textureContent?.[itemName]?.texture
                        || (item ? assets.textureContent?.[itemName]?.texture : null)
                        || (block ? assets.textureContent?.[itemName]?.texture : null);
                    if (tex) {
                        // textureContent already provides a data URL in many versions
                        if (tex.startsWith('data:image')) {
                            const base64 = tex.split(',')[1];
                            const img = globalThis.Buffer.from(base64, 'base64');
                            res.setHeader('Content-Type', 'image/png');
                            return res.end(img);
                        }
                    }
                    // If textureContent missing, try static path resolution inside package
                    // Helps with some strange blocks like Leaf Litter
                    const guessPaths = [];
                    const base = assets.directory;
                    guessPaths.push(path.join(base, 'items', `${itemName}.png`));
                    guessPaths.push(path.join(base, 'blocks', `${itemName}.png`));
                    for (const p of guessPaths) {
                        try {
                            const fsMod = await import('fs');
                            const buf = fsMod.readFileSync(p);
                            res.setHeader('Content-Type', 'image/png');
                            return res.end(buf);
                        } catch { /* ignore */ }
                    }
                } catch { /* ignore */ }
            }
            // Not found, fallback svg
            res.setHeader('Content-Type', 'image/svg+xml');
            res.status(404).send('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="100%" height="100%" fill="#444"/><text x="50%" y="55%" font-size="12" fill="#bbb" text-anchor="middle">?</text></svg>');
        } catch (e) {
            res.setHeader('Content-Type', 'image/svg+xml');
            res.status(500).send('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="100%" height="100%" fill="#444"/><text x="50%" y="55%" font-size="12" fill="#bbb" text-anchor="middle">!</text></svg>');
        }
    });

    // Socket.io connection handling
    io.on('connection', (socket) => {
        let curAgentName = null;
        console.log('Client connected');

        agentsStatusUpdate(socket);

        socket.on('create-agent', async (settings, callback) => {
            console.log('API create agent...');
            for (let key in settings_spec) {
                if (!(key in settings)) {
                    if (settings_spec[key].required) {
                        callback({ success: false, error: `Setting ${key} is required` });
                        return;
                    }
                    else {
                        settings[key] = settings_spec[key].default;
                    }
                }
            }
            for (let key in settings) {
                if (!(key in settings_spec)) {
                    delete settings[key];
                }
            }
            if (settings.profile?.name) {
                if (settings.profile.name in agent_connections) {
                    callback({ success: false, error: 'Agent already exists' });
                    return;
                }
                let returned = await mindcraft.createAgent(settings);
                callback({ success: returned.success, error: returned.error });
                let name = settings.profile.name;
                if (!returned.success && agent_connections[name]) {
                    mindcraft.destroyAgent(name);
                    delete agent_connections[name];
                }
                agentsStatusUpdate();
            }
            else {
                console.error('Agent name is required in profile');
                callback({ success: false, error: 'Agent name is required in profile' });
            }
        });

        socket.on('get-settings', (agentName, callback) => {
            if (agent_connections[agentName]) {
                callback({ settings: agent_connections[agentName].settings });
            } else {
                callback({ error: `Agent '${agentName}' not found.` });
            }
        });

        socket.on('connect-agent-process', (agentName) => {
            if (agent_connections[agentName]) {
                agent_connections[agentName].socket = socket;
                agentsStatusUpdate();
            }
        });

        socket.on('login-agent', (agentName) => {
            if (agent_connections[agentName]) {
                agent_connections[agentName].socket = socket;
                agent_connections[agentName].in_game = true;
                curAgentName = agentName;
                agentsStatusUpdate();
            }
            else {
                console.warn(`Unregistered agent ${agentName} tried to login`);
            }
        });

        socket.on('disconnect', () => {
            if (agent_connections[curAgentName]) {
                console.log(`Agent ${curAgentName} disconnected`);
                agent_connections[curAgentName].in_game = false;
                agent_connections[curAgentName].socket = null;
                agentsStatusUpdate();
            }
            if (agent_listeners.includes(socket)) {
                removeListener(socket);
            }
        });

        socket.on('chat-message', (agentName, json) => {
            if (!agent_connections[agentName]) {
                console.warn(`Agent ${agentName} tried to send a message but is not logged in`);
                return;
            }
            console.log(`${curAgentName} sending message to ${agentName}: ${json.message}`);
            agent_connections[agentName].socket.emit('chat-message', curAgentName, json);
        });

        socket.on('set-agent-settings', (agentName, settings) => {
            const agent = agent_connections[agentName];
            if (agent) {
                agent.setSettings(settings);
                agent.socket.emit('restart-agent');
            }
        });

        socket.on('restart-agent', (agentName) => {
            console.log(`Restarting agent: ${agentName}`);
            agent_connections[agentName].socket.emit('restart-agent');
        });

        socket.on('stop-agent', (agentName) => {
            mindcraft.stopAgent(agentName);
        });

        socket.on('start-agent', (agentName) => {
            mindcraft.startAgent(agentName);
        });

        socket.on('destroy-agent', (agentName) => {
            if (agent_connections[agentName]) {
                mindcraft.destroyAgent(agentName);
                delete agent_connections[agentName];
            }
            agentsStatusUpdate();
        });

        socket.on('stop-all-agents', () => {
            console.log('Killing all agents');
            for (let agentName in agent_connections) {
                mindcraft.stopAgent(agentName);
            }
        });

        socket.on('shutdown', () => {
            console.log('Shutting down');
            for (let agentName in agent_connections) {
                mindcraft.stopAgent(agentName);
            }
            // wait 2 seconds
            setTimeout(() => {
                console.log('Exiting MindServer');
                globalThis.process.exit(0);
            }, 2000);
            
        });

		socket.on('send-message', (agentName, data) => {
			if (!agent_connections[agentName]) {
				console.warn(`Agent ${agentName} not in game, cannot send message via MindServer.`);
                return;
			}
			try {
                agent_connections[agentName].socket.emit('send-message', data);
			} catch (error) {
				console.error('Error: ', error);
			}
		});

        socket.on('bot-output', (agentName, message) => {
            io.emit('bot-output', agentName, message);
            if (activeRunLogPath) {
                try {
                    const line = `[${new Date().toISOString()}] [${agentName}] ${String(message).replace(/\r?\n/g, ' ')}\n`;
                    appendFileSync(activeRunLogPath, line);
                } catch { /* ignore */ }
            }
        });

        socket.on('listen-to-agents', () => {
            addListener(socket);
        });

        socket.on('run-architect', (req = {}, callback) => {
            const cb = typeof callback === 'function' ? callback : () => {};
            if (activeArchitectJob) {
                cb({ success: false, error: 'An Architect job is already running. Please wait for it to finish.' });
                return;
            }
            if (!req.imagePath) {
                cb({ success: false, error: 'imagePath is required.' });
                return;
            }
            const repoRoot = path.resolve(__dirname, '../..');
            const cliPath = path.resolve(__dirname, '../architect/cli.js');
            const profile = req.profile || './profiles/muse1.json';
            const rounds = Math.max(1, Math.min(6, Math.floor(Number(req.rounds) || 6)));
            const origin = Array.isArray(req.origin) && req.origin.length === 3
                ? req.origin.map((v) => Math.floor(Number(v) || 0)).join(',')
                : '0,-60,0';
            const onlineAgents = Object.entries(agent_connections).filter(([, c]) => c.in_game && c.socket);
            const agentCount = Math.max(1, onlineAgents.length);

            const args = [
                cliPath,
                '--image', String(req.imagePath),
                '--profile', String(profile),
                '--rounds', String(rounds),
                `--origin=${origin}`,
                '--agents', String(agentCount),
                '--json-events',
            ];
            const explicitRun = req.run ?? (process.env.MINDCRAFT_RUN_NUMBER ? Number(process.env.MINDCRAFT_RUN_NUMBER) : null);
            if (req.name) args.push('--name', String(req.name));
            if (Number.isFinite(explicitRun) && explicitRun > 0) args.push('--run', String(explicitRun));

            console.log(`[MindServer] Spawning headless Architect: ${process.execPath} ${args.join(' ')}`);
            const child = spawn(process.execPath, args, { cwd: repoRoot });
            activeArchitectJob = child;

            let stdoutBuf = '';
            let stderrBuf = '';
            let doneEvent = null;

            child.stdout.on('data', (chunk) => {
                stdoutBuf += chunk.toString();
                const lines = stdoutBuf.split('\n');
                stdoutBuf = lines.pop();
                for (const line of lines) {
                    const trimmed = line.trim();
                    if (!trimmed) continue;
                    if (trimmed.startsWith('EVENT_JSON:')) {
                        try {
                            const evt = JSON.parse(trimmed.slice('EVENT_JSON:'.length));
                            if (evt.stage === 'done') doneEvent = evt;
                            socket.emit('architect-progress', evt);
                        } catch { /* ignore malformed event */ }
                    } else {
                        console.log('[Architect]', trimmed);
                    }
                }
            });

            child.stderr.on('data', (chunk) => {
                stderrBuf += chunk.toString();
                console.error('[Architect stderr]', chunk.toString().trim());
            });

            child.on('error', (err) => {
                if (activeArchitectJob === child) activeArchitectJob = null;
                cb({ success: false, error: err.message });
            });

            child.on('close', (code) => {
                if (activeArchitectJob === child) activeArchitectJob = null;
                if (code !== 0 || !doneEvent) {
                    const errText = stderrBuf.trim().slice(-400) || `Architect exited with code ${code}`;
                    cb({ success: false, error: errText });
                    return;
                }
                try {
                    const absTaskPath = path.isAbsolute(doneEvent.taskPath)
                        ? doneEvent.taskPath
                        : path.resolve(repoRoot, doneEvent.taskPath);
                    const taskFile = JSON.parse(readFileSync(absTaskPath, 'utf8'));
                    const taskData = taskFile[doneEvent.taskId] || Object.values(taskFile)[0];
                    const payload = {
                        taskPath: doneEvent.taskPath,
                        taskId: doneEvent.taskId,
                        taskData,
                        summary: doneEvent.summary,
                        requestedBy: curAgentName,
                    };
                    if (doneEvent.consoleLogPath) {
                        activeRunLogPath = path.isAbsolute(doneEvent.consoleLogPath)
                            ? doneEvent.consoleLogPath
                            : path.resolve(repoRoot, doneEvent.consoleLogPath);
                        try {
                            appendFileSync(
                                activeRunLogPath,
                                `\n=== LIVE MINDCRAFT BUILD STREAM (Run ${doneEvent.runNumber || ''}) ===\n`
                            );
                        } catch { /* ignore */ }
                    }
                    for (const [agentName, conn] of Object.entries(agent_connections)) {
                        if (conn.settings) {
                            conn.settings.task = { ...taskData, task_id: doneEvent.taskId };
                            conn.settings.blocked_actions = [];
                        }
                        if (conn.in_game && conn.socket) {
                            console.log(`[MindServer] Broadcasting load-blueprint "${doneEvent.taskId}" to ${agentName}`);
                            conn.socket.emit('load-blueprint', payload);
                        }
                    }
                    cb({ success: true, ...doneEvent });
                } catch (err) {
                    cb({ success: false, error: `Failed to broadcast blueprint: ${err.message}` });
                }
            });
        });

        socket.on('persist-agent-task', (req = {}) => {
            if (curAgentName && agent_connections[curAgentName]?.settings && req.taskData) {
                agent_connections[curAgentName].settings.task = {
                    ...req.taskData,
                    task_id: req.taskId || req.taskData.task_id,
                };
                agent_connections[curAgentName].settings.blocked_actions = [];
            }
        });

        socket.on('spawn-builders', async (req = {}, callback) => {
            const cb = typeof callback === 'function' ? callback : () => {};
            try {
                const repoRoot = path.resolve(__dirname, '../..');
                const absTaskPath = path.isAbsolute(req.taskPath || '')
                    ? req.taskPath
                    : path.resolve(repoRoot, req.taskPath || '');
                if (!req.taskPath || !existsSync(absTaskPath)) {
                    cb({ success: false, error: `Task file not found: ${req.taskPath}` });
                    return;
                }
                const taskFile = JSON.parse(readFileSync(absTaskPath, 'utf8'));
                const taskId = req.taskId || Object.keys(taskFile)[0];
                const taskData = taskFile[taskId];
                if (!taskData) {
                    cb({ success: false, error: `No task entry found in ${req.taskPath}` });
                    return;
                }
                const baseConn = agent_connections[curAgentName] || Object.values(agent_connections)[0];
                if (!baseConn?.settings) {
                    cb({ success: false, error: 'No active agent settings template available to spawn builders.' });
                    return;
                }
                const profiles = Array.isArray(req.profiles) ? req.profiles : [];
                const spawned = [];
                const skipped = [];
                for (const pPath of profiles) {
                    const absProf = path.isAbsolute(pPath) ? pPath : path.resolve(repoRoot, pPath);
                    if (!existsSync(absProf)) {
                        skipped.push(`${pPath} (not found)`);
                        continue;
                    }
                    const profile = JSON.parse(readFileSync(absProf, 'utf8'));
                    if (agent_connections[profile.name]) {
                        skipped.push(`${profile.name} (already registered)`);
                        continue;
                    }
                    const builderSettings = {
                        ...JSON.parse(JSON.stringify(baseConn.settings)),
                        profile,
                        blocked_actions: [],
                        task: { ...taskData, task_id: taskId },
                    };
                    const res = await mindcraft.createAgent(builderSettings);
                    if (res.success) spawned.push(profile.name);
                    else skipped.push(`${profile.name} (${res.error})`);
                }
                agentsStatusUpdate();
                cb({ success: true, spawned, skipped });
            } catch (err) {
                cb({ success: false, error: err.message });
            }
        });
    });

    if (host_public) {
        console.log('Public hosting not supported yet. Using localhost.');
    }
    const host = `0.0.0.0`; // This is set to expose on the network
    server.listen(port, host, () => {
        console.log(`MindServer running on port ${port} on host ${host}`);
    });

    return server;
}

function agentsStatusUpdate(socket) {
    if (!socket) {
        socket = io;
    }
    let agents = [];
    for (let agentName in agent_connections) {
        const conn = agent_connections[agentName];
        agents.push({
            name: agentName, 
            in_game: conn.in_game,
            viewerPort: conn.viewer_port,
            socket_connected: !!conn.socket
        });
    };
    socket.emit('agents-status', agents);
}


let listenerInterval = null;
function addListener(listener_socket) {
    agent_listeners.push(listener_socket);
    if (agent_listeners.length === 1) {
        listenerInterval = setInterval(async () => {
            const states = {};
            for (let agentName in agent_connections) {
                let agent = agent_connections[agentName];
                if (agent.in_game) {
                    try {
                        const state = await new Promise((resolve) => {
                            agent.socket.emit('get-full-state', (s) => resolve(s));
                        });
                        states[agentName] = state;
                    } catch (e) {
                        states[agentName] = { error: String(e) };
                    }
                }
            }
            for (let listener of agent_listeners) {
                listener.emit('state-update', states);
            }
        }, 1000);
    }
}

function removeListener(listener_socket) {
    agent_listeners.splice(agent_listeners.indexOf(listener_socket), 1);
    if (agent_listeners.length === 0) {
        clearInterval(listenerInterval);
        listenerInterval = null;
    }
}

// Optional: export these if you need access to them from other files
export const getIO = () => io;
export const getServer = () => server;
export const numStateListeners = () => agent_listeners.length;
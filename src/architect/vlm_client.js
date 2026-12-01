/**
 * Standalone Vision LLM client for the headless Architect agent.
 * Reads Mindcraft profile JSONs (e.g. profiles/muse1.json) and keys.json,
 * supporting OpenAI / OpenAI-compatible (Muse), Google Gemini, Anthropic, and Ollama.
 */
import fs from 'fs';
import OpenAIApi from 'openai';
import { GoogleGenAI } from '@google/genai';
import Anthropic from '@anthropic-ai/sdk';
import { getKey, hasKey } from '../utils/keys.js';

export function loadProfileModelConfig(profilePath = './profiles/muse1.json') {
    const raw = JSON.parse(fs.readFileSync(profilePath, 'utf8'));
    const modelCfg = typeof raw.model === 'string' ? { model: raw.model } : { ...(raw.model || {}) };
    let api = modelCfg.api;
    const modelName = modelCfg.model || 'muse-spark-1.3-contributor';
    if (!api) {
        if (modelName.includes('gemini') || modelName.startsWith('google/')) api = 'google';
        else if (modelName.includes('claude') || modelName.startsWith('anthropic/')) api = 'anthropic';
        else if (modelName.includes('ollama') || modelName.includes('local')) api = 'ollama';
        else api = 'openai';
    }
    return {
        profileName: raw.name || 'architect',
        api,
        model: modelName.replace(/^(openai|google|anthropic|ollama)\//, ''),
        url: modelCfg.url || null,
        params: modelCfg.params || {},
    };
}

export function parseJsonResponse(rawText) {
    const text = String(rawText || '').trim();
    if (!text) throw new Error('Empty response from VLM.');
    // Strip markdown code fences if present
    const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = fenceMatch ? fenceMatch[1].trim() : text;
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start === -1 || end === -1 || end <= start) {
        throw new Error(`No JSON object found in VLM output (preview: ${text.slice(0, 200)})`);
    }
    const jsonSlice = candidate.slice(start, end + 1);
    return JSON.parse(jsonSlice);
}

export class ArchitectVLMClient {
    constructor(profilePath = './profiles/muse1.json') {
        this.cfg = loadProfileModelConfig(profilePath);
    }

    get modelLabel() {
        return `${this.cfg.api}:${this.cfg.model}`;
    }

    async sendVisionPrompt({
        systemPrompt,
        userText,
        imageBuffers = [],
        maxTokens = 4096,
        temperature = 0.2,
    }) {
        const t0 = Date.now();
        const { api, model, url, params } = this.cfg;

        if (api === 'openai') {
            const config = { apiKey: getKey('OPENAI_API_KEY') };
            if (url) config.baseURL = url;
            if (hasKey('OPENAI_ORG_ID')) config.organization = getKey('OPENAI_ORG_ID');
            const openai = new OpenAIApi(config);

            const userParts = [{ type: 'text', text: userText }];
            for (const buf of imageBuffers) {
                userParts.push({
                    type: 'image_url',
                    image_url: { url: `data:image/jpeg;base64,${buf.toString('base64')}` },
                });
            }

            const pack = {
                model,
                messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userParts },
                ],
                temperature,
                ...params,
            };
            if (!model.includes('muse') && !model.includes('o1') && !model.includes('o3')) {
                pack.max_tokens = maxTokens;
            }
            if (model.includes('o1') || model.includes('o3')) {
                delete pack.temperature;
            }
            let completion = await openai.chat.completions.create(pack);
            let text = completion.choices?.[0]?.message?.content || '';
            if (!text.trim()) {
                // Retry once if reasoning model returned empty content
                completion = await openai.chat.completions.create(pack);
                text = completion.choices?.[0]?.message?.content || '';
            }
            return {
                text,
                usage: completion.usage || null,
                latencyMs: Date.now() - t0,
            };
        }

        if (api === 'google') {
            const genAI = new GoogleGenAI({ apiKey: getKey('GEMINI_API_KEY') });
            const parts = [{ text: userText }];
            for (const buf of imageBuffers) {
                parts.push({
                    inlineData: {
                        data: buf.toString('base64'),
                        mimeType: 'image/jpeg',
                    },
                });
            }
            const result = await genAI.models.generateContent({
                model,
                contents: [{ role: 'user', parts }],
                config: {
                    systemInstruction: systemPrompt,
                    temperature,
                    maxOutputTokens: maxTokens,
                    ...params,
                },
            });
            return {
                text: result.text || '',
                usage: result.usageMetadata || null,
                latencyMs: Date.now() - t0,
            };
        }

        if (api === 'anthropic') {
            const client = new Anthropic({ apiKey: getKey('ANTHROPIC_API_KEY') });
            const content = [];
            for (const buf of imageBuffers) {
                content.push({
                    type: 'image',
                    source: {
                        type: 'base64',
                        media_type: 'image/jpeg',
                        data: buf.toString('base64'),
                    },
                });
            }
            content.push({ type: 'text', text: userText });
            const msg = await client.messages.create({
                model,
                max_tokens: maxTokens,
                system: systemPrompt,
                messages: [{ role: 'user', content }],
            });
            const text = (msg.content || []).map((c) => c.text || '').join('');
            return {
                text,
                usage: msg.usage || null,
                latencyMs: Date.now() - t0,
            };
        }

        if (api === 'ollama') {
            const baseUrl = (url || 'http://127.0.0.1:11434').replace(/\/$/, '');
            const res = await fetch(`${baseUrl}/api/chat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model,
                    stream: false,
                    options: { temperature, num_predict: maxTokens, ...(params || {}) },
                    messages: [
                        { role: 'system', content: systemPrompt },
                        {
                            role: 'user',
                            content: userText,
                            images: imageBuffers.map((b) => b.toString('base64')),
                        },
                    ],
                }),
            });
            if (!res.ok) throw new Error(`Ollama HTTP ${res.status}: ${await res.text()}`);
            const data = await res.json();
            return {
                text: data.message?.content || '',
                usage: null,
                latencyMs: Date.now() - t0,
            };
        }

        throw new Error(`Unsupported Architect API "${api}"`);
    }
}

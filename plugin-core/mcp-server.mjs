#!/usr/bin/env node
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AGENT_CONFIG } from './agent-config.mjs'
import { createMcpServer } from './mcp-core.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = process.env.PLUGIN_ROOT || path.resolve(__dirname, '..')

const server = createMcpServer(AGENT_CONFIG, { pluginRoot: PLUGIN_ROOT })
server.start()

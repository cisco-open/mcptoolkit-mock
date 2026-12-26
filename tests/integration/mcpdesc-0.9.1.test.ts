// Copyright 2026 Cisco Systems, Inc. and its affiliates
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Integration tests for MCP Description 0.9.1 documents
 */

import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { MCPTestClient } from '../helpers/mcp-client.js';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));

describe('mcpdesc 0.9.1 - integration tests', () => {
  let client: MCPTestClient;
  const mcpdescPath = join(__dirname, '../fixtures/mcpdesc/mcpdesc-0.9.1-empty-lists.mcpdesc.json');

  beforeAll(async () => {
    client = new MCPTestClient();
    await client.connect({ mcpdescPath });
    await client.send('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'mcpmock-test', version: '1.0.0' }
    });
  });

  afterAll(async () => {
    await client.close();
  });

  it('should list declared tools', async () => {
    const response = await client.send('tools/list');
    const result = response.result as { tools: Array<{ name: string }> };

    expect(result.tools.map(tool => tool.name)).toEqual(['get-forecast']);
  });

  it('should serve explicitly empty primitive lists', async () => {
    const prompts = await client.send('prompts/list');
    const resources = await client.send('resources/list');

    expect(prompts.result).toEqual({ prompts: [] });
    expect(resources.result).toEqual({ resources: [] });
  });
});

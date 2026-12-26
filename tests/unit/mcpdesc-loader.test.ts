// Copyright 2026 Cisco Systems, Inc. and its affiliates
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Unit tests for McpDescLoader
 */

import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { writeFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McpDescLoader } from '../../src/lib/mcpdesc-loader.js';
import {
  McpDescLoadError,
  UnsupportedSchemaVersionError,
  SchemaValidationError
} from '../../src/lib/types.js';

describe('McpDescLoader', () => {
  const testDir = join(process.cwd(), 'tests', 'fixtures', 'test-mcpdesc');
  const validMcpDescPath = join(process.cwd(), 'tests', 'fixtures', 'mcpdesc', 'api-inventory.mcpdesc.json');

  beforeAll(async () => {
    // Create test directory for temporary test files
    await mkdir(testDir, { recursive: true });
  });

  describe('load()', () => {
    it('should load a valid mcpdesc file', async () => {
      const loader = new McpDescLoader();
      const desc = await loader.load(validMcpDescPath);

      expect(desc).toBeDefined();
      expect(desc.mcpdesc).toBe('0.9.0');
      expect(desc.info).toBeDefined();
      expect(desc.info.name).toBeDefined();
      expect(Array.isArray(desc.tools)).toBe(true);
      expect(Array.isArray(desc.resources)).toBe(true);
      expect(Array.isArray(desc.prompts)).toBe(true);
    });

    it('should throw McpDescLoadError when file does not exist', async () => {
      const loader = new McpDescLoader();
      const nonExistentPath = join(testDir, 'non-existent.mcpdesc.json');

      await expect(loader.load(nonExistentPath)).rejects.toThrow(McpDescLoadError);
      await expect(loader.load(nonExistentPath)).rejects.toThrow(/Failed to read/);
    });

    it('should throw McpDescLoadError when file is not valid JSON', async () => {
      const loader = new McpDescLoader();
      const invalidJsonPath = join(testDir, 'invalid.mcpdesc.json');
      
      // Create invalid JSON file
      await writeFile(invalidJsonPath, 'this is not valid JSON {]', 'utf-8');

      await expect(loader.load(invalidJsonPath)).rejects.toThrow(McpDescLoadError);
    });

    it('should throw McpDescLoadError when JSON is not an object', async () => {
      const loader = new McpDescLoader();
      const arrayJsonPath = join(testDir, 'array.mcpdesc.json');
      
      // Create JSON array (not object)
      await writeFile(arrayJsonPath, '["this", "is", "an", "array"]', 'utf-8');

      await expect(loader.load(arrayJsonPath)).rejects.toThrow(McpDescLoadError);
      await expect(loader.load(arrayJsonPath)).rejects.toThrow(/missing or invalid "mcpdesc" field/);
    });

    it('should throw McpDescLoadError when mcpdesc field is missing', async () => {
      const loader = new McpDescLoader();
      const noVersionPath = join(testDir, 'no-version.mcpdesc.json');
      
      // Create file without mcpdesc field
      await writeFile(noVersionPath, JSON.stringify({
        info: { name: 'test', version: '1.0.0' },
        transports: [{ type: 'stdio', command: 'node' }],
        tools: []
      }), 'utf-8');

      await expect(loader.load(noVersionPath)).rejects.toThrow(McpDescLoadError);
      await expect(loader.load(noVersionPath)).rejects.toThrow(/missing or invalid "mcpdesc" field/);
    });

    it('should throw UnsupportedSchemaVersionError for unsupported version', async () => {
      const loader = new McpDescLoader();
      const unsupportedVersionPath = join(testDir, 'unsupported-version.mcpdesc.json');
      
      // Create file with unsupported version
      await writeFile(unsupportedVersionPath, JSON.stringify({
        mcpdesc: '99.99.99',
        info: { name: 'test', version: '1.0.0' },
        transports: [{ type: 'stdio', command: 'node' }],
        tools: []
      }), 'utf-8');

      await expect(loader.load(unsupportedVersionPath)).rejects.toThrow(UnsupportedSchemaVersionError);
      
      try {
        await loader.load(unsupportedVersionPath);
      } catch (error) {
        if (error instanceof UnsupportedSchemaVersionError) {
          expect(error.receivedVersion).toBe('99.99.99');
          expect(error.supportedVersions).toContain('0.9.0');
        }
      }
    });

    it('should throw SchemaValidationError when file fails schema validation', async () => {
      const loader = new McpDescLoader();
      const invalidSchemaPath = join(testDir, 'invalid-schema.mcpdesc.json');
      
      // Create file with correct version but invalid structure (missing required fields)
      await writeFile(invalidSchemaPath, JSON.stringify({
        mcpdesc: '0.9.0'
        // Missing required fields: info and protocolVersions
      }), 'utf-8');

      await expect(loader.load(invalidSchemaPath)).rejects.toThrow(SchemaValidationError);
      
      try {
        await loader.load(invalidSchemaPath);
      } catch (error) {
        if (error instanceof SchemaValidationError) {
          expect(error.errors).toBeDefined();
          expect(Array.isArray(error.errors)).toBe(true);
          expect(error.errors!.length).toBeGreaterThan(0);
        }
      }
    });

    describe('mcpdesc 0.9.1', () => {
      const stablePath = join(process.cwd(), 'tests', 'fixtures', 'mcpdesc', 'mcpdesc-0.9.1-empty-lists.mcpdesc.json');
      let variantDir: string;

      beforeAll(async () => {
        variantDir = await mkdtemp(join(tmpdir(), 'mcpmock-0.9.1-'));
      });

      afterAll(async () => {
        await rm(variantDir, { recursive: true, force: true });
      });

      async function writeVariant(name: string, mutate: (doc: any) => void): Promise<string> {
        const doc = JSON.parse(await readFile(stablePath, 'utf-8'));
        mutate(doc);
        const path = join(variantDir, name);
        await writeFile(path, JSON.stringify(doc), 'utf-8');
        return path;
      }

      it('should load a document with empty primitive lists', async () => {
        const desc = await new McpDescLoader().load(stablePath);

        expect(desc.mcpdesc).toBe('0.9.1');
        expect(desc.resources).toEqual([]);
        expect(desc.prompts).toEqual([]);
        expect((desc.tools?.[0] as { elicitations?: unknown[] }).elicitations).toEqual([]);
      });

      it('should fail fast when $schema targets a retired release candidate', async () => {
        const path = await writeVariant('retired-rc.mcpdesc.json', doc => {
          doc.$schema = 'https://mcpdesc.org/schema/mcp-description/0.9.1-rc.1.json';
        });

        await expect(new McpDescLoader().load(path)).rejects.toThrow(McpDescLoadError);
        await expect(new McpDescLoader().load(path)).rejects.toThrow(/0\.9\.1-rc\.1/);
      });

      it('should reject elicitation steps that contradict an empty elicitations list', async () => {
        const path = await writeVariant('elicitation-contradiction.mcpdesc.json', doc => {
          doc.tools[0].interactionExamples = {
            ask: {
              input: { city: 'Paris' },
              steps: [{
                type: 'elicitation',
                request: {
                  mode: 'form',
                  message: 'Units?',
                  requestedSchema: { type: 'object', properties: { units: { type: 'string' } } }
                },
                response: { action: 'accept', content: { units: 'C' } }
              }],
              result: { content: [{ type: 'text', text: 'ok' }] }
            }
          };
        });

        await expect(new McpDescLoader().load(path)).rejects.toThrow(SchemaValidationError);
        await expect(new McpDescLoader().load(path)).rejects.toThrow(/elicitations is empty/);
      });
    });

    it('should validate all required fields according to schema', async () => {
      const loader = new McpDescLoader();
      const desc = await loader.load(validMcpDescPath);

      // Verify required top-level fields
      expect(desc.mcpdesc).toBeDefined();
      expect(desc.info).toBeDefined();
      expect(desc.protocolVersions).toBeDefined();

      // Verify info structure
      expect(desc.info.name).toBeDefined();
      expect(desc.info.version).toBeDefined();

      // Verify protocol version and optional transport structure
      expect(desc.protocolVersions.length).toBeGreaterThan(0);
      if (desc.transports) {
        expect(desc.transports[0].type).toBeDefined();
      }

      // Verify optional capability arrays
      expect(desc.capabilities).toBeDefined();
    });
  });

  describe('getSupportedVersions()', () => {
    it('should return array of supported versions', () => {
      const versions = McpDescLoader.getSupportedVersions();
      
      expect(Array.isArray(versions)).toBe(true);
      expect(versions.length).toBeGreaterThan(0);
      expect(versions).toContain('0.9.0');
    });

    it('should return a copy of the versions array', () => {
      const versions1 = McpDescLoader.getSupportedVersions();
      const versions2 = McpDescLoader.getSupportedVersions();
      
      expect(versions1).not.toBe(versions2); // Different array instances
      expect(versions1).toEqual(versions2); // But same contents
    });
  });
});

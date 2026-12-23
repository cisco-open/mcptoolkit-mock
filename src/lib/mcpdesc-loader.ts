// Copyright 2026 Cisco Systems, Inc. and its affiliates
//
// SPDX-License-Identifier: Apache-2.0

/**
 * McpDesc loader - Load and validate MCP description files
 * Supports multiple mcpdesc schema versions with version-specific validation
 */

import { readFile } from 'node:fs/promises';
import { loadYamlOrJson } from './yaml-loader.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';
import type { AnySchema } from 'ajv';
import addFormatsDefault from 'ajv-formats';
import { resolveMcpDescriptionSpecification, validateMcpDescription } from '@mcpdesc/validator/standalone';
import { convertMcpDescriptionVersion, resolveMcpDescriptionComponentReferences } from '@mcpdesc/core';
import type { McpDescFile } from './types.js';
import {
  getSupportedVersions,
  getSchemaFileForVersion,
  isVersionDeprecated
} from './schema-versions.js';

// Get the default export properly for ajv-formats
const addFormats = addFormatsDefault.default || addFormatsDefault;

// ANSI color codes for warnings
const YELLOW = '\x1b[33m';
const RESET = '\x1b[0m';

/**
 * Load and validate an mcpdesc file with multi-version support
 */
export class McpDescLoader {
  private ajv: Ajv2020;
  private validators: Map<string, ValidateFunction> = new Map();

  constructor() {
    // 0.8.0, 0.9.0, and 0.9.1 use JSON Schema 2020-12.
    this.ajv = new Ajv2020({
      allErrors: true,
      verbose: true,
      strict: false
    });
    addFormats(this.ajv);
  }

  /**
   * Get or create validator for a specific schema version
   * Validators are compiled on first use and cached for performance
   * 
   * Supports semantic versioning: newer patch versions can be validated
   * with older known schemas (e.g., 0.7.1 validated with 0.7.0 schema)
   * 
   * @param version - Semver version string (e.g., '0.7.0')
   * @param requestedVersion - Original requested version (for fallback mode)
   * @returns Object with compiled validator and whether schema was exact match
   * @throws Error if schema file cannot be loaded
   */
  private async getValidator(version: string, requestedVersion?: string): Promise<{ validator: ValidateFunction; exactMatch: boolean }> {
    // Determine cache key (use requested version if doing fallback)
    const cacheKey = requestedVersion || version;
    const isExactMatch = !requestedVersion;
    
    // Return cached validator if available
    if (this.validators.has(cacheKey)) {
      return { validator: this.validators.get(cacheKey)!, exactMatch: isExactMatch };
    }

    // Get schema filename for this version (with semantic versioning support)
    const schemaInfo = getSchemaFileForVersion(version);
    if (!schemaInfo) {
      const { UnsupportedSchemaVersionError } = await import('./types.js');
      throw new UnsupportedSchemaVersionError(version, getSupportedVersions());
    }

    const { schemaFile, exactMatch } = schemaInfo;

    // Load schema file
    try {
      // From build/lib/mcpdesc-loader.js, schemas are at ../../schemas/
      const schemaPath = new URL(`../../schemas/${schemaFile}`, import.meta.url).pathname;
      const schemaContent = await readFile(schemaPath, 'utf-8');
      let schema = JSON.parse(schemaContent) as AnySchema;

      // For semantic versioning fallback, relax version constraint
      // Remove 'const' constraint on mcpdesc field to allow newer patch versions
      if (!exactMatch && typeof schema === 'object' && schema !== null) {
        const schemaCopy = JSON.parse(JSON.stringify(schema));
        if (schemaCopy.properties?.mcpdesc?.const) {
          delete schemaCopy.properties.mcpdesc.const;
          // Keep type: string requirement but allow any string
          schemaCopy.properties.mcpdesc = {
            type: 'string',
            description: schemaCopy.properties.mcpdesc.description || 'MCP Description specification version'
          };
        }
        schema = schemaCopy;
      }

      // Compile validator
      const validator = this.ajv.compile(schema);

      // Cache for future use
      this.validators.set(cacheKey, validator);

      return { validator, exactMatch };
    } catch (error) {
      throw new Error(
        `Failed to load mcpdesc schema ${schemaFile}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  /**
   * Load and validate an mcpdesc file from disk
   * Automatically detects schema version and uses appropriate validator
   * 
   * @param filePath - Path to the mcpdesc.json or mcpdesc.yaml file
   * @returns Parsed and validated mcpdesc file
   * @throws McpDescLoadError if file cannot be read or parsed
   * @throws UnsupportedSchemaVersionError if version is not supported
   * @throws SchemaValidationError if file fails schema validation
   */
  async load(filePath: string): Promise<McpDescFile> {
    // Load and parse file (JSON or YAML)
    let data: unknown;
    try {
      data = await loadYamlOrJson(filePath);
    } catch (error) {
      const { McpDescLoadError } = await import('./types.js');
      throw new McpDescLoadError(
        error instanceof Error ? error.message : String(error),
        filePath
      );
    }

    // Check if data is an object
    if (typeof data !== 'object' || data === null) {
      const { McpDescLoadError } = await import('./types.js');
      throw new McpDescLoadError(
        'Failed to parse mcpdesc file as JSON or YAML: File must be a JSON object',
        filePath
      );
    }

    // Check mcpdesc version field
    const version = (data as { mcpdesc?: unknown }).mcpdesc;
    if (typeof version !== 'string') {
      const { McpDescLoadError } = await import('./types.js');
      throw new McpDescLoadError('McpDesc file missing or invalid "mcpdesc" field', filePath);
    }

    // A $schema naming a retired draft or release candidate cannot be honored by this build.
    const specification = resolveMcpDescriptionSpecification(data, { schemaPolicyIfPresent: true });
    const retired = specification.status === 'unresolved'
      ? specification.diagnostics.find(diagnostic => diagnostic.code === 'unsupported-selector')
      : undefined;
    if (retired) {
      const { McpDescLoadError } = await import('./types.js');
      throw new McpDescLoadError(
        `${retired.message ?? 'Unsupported $schema selector'}. ` +
        'This $schema targets a retired MCP Description draft or release candidate that this mcpmock version does not support. ' +
        'Use an mcpmock version that supports it, or update the document to a supported version.',
        filePath
      );
    }

    // Warn if version is deprecated
    if (isVersionDeprecated(version)) {
      console.error(
        `${YELLOW}⚠️  Warning: McpDesc schema version ${version} is deprecated and may be removed in a future version${RESET}`
      );
      console.error(
        `${YELLOW}   Please regenerate the file with a newer version of mcpcontract${RESET}\n`
      );
    }

    // Get validator for this version (throws if unsupported)
    // For semantic versioning fallback, pass original version as second parameter
    const schemaInfo = getSchemaFileForVersion(version);
    const requestedVersion = (schemaInfo && !schemaInfo.exactMatch) ? version : undefined;
    const { validator, exactMatch } = await this.getValidator(version, requestedVersion);

    // Warn if using semantic versioning fallback (newer patch version)
    if (!exactMatch && schemaInfo) {
      // Extract version from schema filename (e.g., "0.6.0" from "mcpdesc-schema-v0.6.0.json")
      const match = schemaInfo.schemaFile.match(/v(\d+\.\d+\.\d+)/);
      const schemaVersion = match ? match[1] : 'unknown';
      console.error(
        `${YELLOW}ℹ️  Info: Validating mcpdesc schema ${version} using compatible schema ${schemaVersion}${RESET}`
      );
      console.error(
        `${YELLOW}   Semantic versioning: patch version differences are backward compatible${RESET}\n`
      );
    }

    // Validate against version-specific schema
    const valid = validator(data);

    if (!valid) {
      const { SchemaValidationError } = await import('./types.js');
      const errors = validator.errors || [];
      const errorMessages = errors
        .map((err: { instancePath?: string; message?: string }) => {
          const path = err.instancePath || 'root';
          return `  - ${path}: ${err.message}`;
        })
        .join('\n');

      throw new SchemaValidationError(
        `McpDesc file failed schema validation:\n${errorMessages}`,
        errors
      );
    }

    let normalized = data;

    if (version === '0.8.0') {
      const conversion = convertMcpDescriptionVersion(data, {
        from: '0.8.0',
        to: '0.9.0'
      });
      if (!conversion.ok) {
        const { SchemaValidationError } = await import('./types.js');
        throw new SchemaValidationError(
          `McpDesc 0.8.0 to 0.9.0 conversion failed:\n${conversion.diagnostics.map(diagnostic => `  - ${diagnostic.message ?? diagnostic.code}`).join('\n')}`,
          [...conversion.diagnostics]
        );
      }
      normalized = conversion.value;
    }

    const protocolVersions = (normalized as { protocolVersions?: unknown }).protocolVersions;
    const supported = Array.isArray(protocolVersions)
      ? protocolVersions.filter(v => typeof v === 'string' && v !== '2026-07-28')
      : [];
    if (supported.length === 0) {
      const { McpDescLoadError } = await import('./types.js');
      throw new McpDescLoadError(
        'MCP protocol 2026-07-28 is stateless and is not supported by mcpmock. Use the dedicated stateless MCP CLI instead.',
        filePath
      );
    }
    if (Array.isArray(protocolVersions) && protocolVersions.includes('2026-07-28')) {
      console.error(`${YELLOW}⚠️  Warning: mcpmock supports protocol revisions through 2025-11-25; ignoring 2026-07-28 declarations${RESET}`);
    }

    const resolved = resolveMcpDescriptionComponentReferences(normalized);
    if (resolved.ok) normalized = resolved.value;

    const semantic = validateMcpDescription(normalized);
    if (!semantic.valid) {
      const { SchemaValidationError } = await import('./types.js');
      const errors = semantic.diagnostics
        .filter(diagnostic => diagnostic.severity === 'error')
        .map(diagnostic => ({
          instancePath: `/${diagnostic.path.join('/')}`,
          message: diagnostic.message ?? diagnostic.rule ?? 'Semantic validation failed'
        }));

      throw new SchemaValidationError(
        `McpDesc file failed semantic validation:\n${errors.map(error => `  - ${error.instancePath}: ${error.message}`).join('\n')}`,
        errors
      );
    }

    return normalized as McpDescFile;
  }

  /**
   * Get list of supported mcpdesc schema versions
   */
  static getSupportedVersions(): string[] {
    return getSupportedVersions();
  }
}

/**
 * @deprecated Use McpDescLoader instead
 */
export const DumpLoader = McpDescLoader;

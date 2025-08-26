import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { ViteConfigEditor, PluginSpec, FormatOptions } from '../src';

describe('ViteConfigEditor', () => {
  let tempDir: string;
  let testFile: string;

  beforeEach(() => {
    // Create temp directory for tests
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vite-config-test-'));
    testFile = path.join(tempDir, 'vite.config.ts');
  });

  afterEach(() => {
    // Clean up temp directory
    if (fs.existsSync(tempDir)) {
      // Use rmdirSync for compatibility with older Node versions
      fs.rmdirSync(tempDir, { recursive: true });
    }
  });

  describe('Core Functionality', () => {
    it('should handle default imports correctly', async () => {
      fs.writeFileSync(
        testFile,
        `import react from '@vitejs/plugin-react';
export default { plugins: [] };`
      );

      const editor = ViteConfigEditor.open(testFile);
      const identifier = editor.ensureDefaultImport(
        '@vitejs/plugin-react',
        'customReact'
      );

      expect(identifier).toBe('react');

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content).not.toContain('customReact');
    });

    it('should wrap config with defineConfig', async () => {
      fs.writeFileSync(testFile, 'export default { plugins: [] };');

      const editor = ViteConfigEditor.open(testFile);
      editor.ensureDefineConfigWrap();

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content).toContain('defineConfig({');
    });

    it('should add plugins without duplicates', async () => {
      fs.writeFileSync(testFile, 'export default { plugins: [] };');

      const editor = ViteConfigEditor.open(testFile);
      const spec: PluginSpec = {
        from: '@vitejs/plugin-react',
        callee: 'react',
        importKind: 'default',
      };

      editor.ensurePluginCall(spec);
      editor.ensurePluginCall(spec); // Should not duplicate

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content.match(/react\(\)/g)?.length).toBe(1);
    });
  });

  describe('Property Management', () => {
    it('should set string properties', async () => {
      fs.writeFileSync(testFile, 'export default {};');

      const editor = ViteConfigEditor.open(testFile);
      editor.setString('base', '/app/');

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content).toContain("base: '/app/'");
    });

    it('should set nested properties', async () => {
      fs.writeFileSync(testFile, 'export default {};');

      const editor = ViteConfigEditor.open(testFile);
      editor.setNumber('server.port', 5173);

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content).toContain('port: 5173');
    });

    it('should handle arrays uniquely', async () => {
      fs.writeFileSync(
        testFile,
        'export default { resolve: { extensions: [] } };'
      );

      const editor = ViteConfigEditor.open(testFile);
      editor.addUniqueStringToArray('resolve.extensions', '.js');
      editor.addUniqueStringToArray('resolve.extensions', '.js'); // Should not duplicate

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content.match(/\.js/g)?.length).toBe(1);
    });
  });

  describe('Error Handling', () => {
    it('should provide clear error for missing file', () => {
      const nonExistent = path.join(tempDir, 'missing.ts');

      expect(() => {
        ViteConfigEditor.open(nonExistent);
      }).toThrow(/Cannot find config file/);
    });
  });

  describe('Type Exports', () => {
    it('should export required types', () => {
      const spec: PluginSpec = {
        from: '@vitejs/plugin-react',
        callee: 'react',
        importKind: 'default',
      };

      const options: FormatOptions = {
        format: true,
      };

      expect(spec).toBeDefined();
      expect(options).toBeDefined();
    });
  });
});

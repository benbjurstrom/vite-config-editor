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

  describe('Import Resolution', () => {
    it('should handle default import conflicts correctly', async () => {
      // Create config with existing default import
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

      // Should return existing import name, not create duplicate
      expect(identifier).toBe('react');

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content).toContain("import react from '@vitejs/plugin-react'");
      expect(content).not.toContain('customReact');
    });

    it('should handle named import aliasing', async () => {
      fs.writeFileSync(testFile, 'export default { plugins: [] };');

      const editor = ViteConfigEditor.open(testFile);
      const identifier = editor.ensureNamedImport('vite', 'defineConfig', 'dc');

      expect(identifier).toBe('dc');

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content).toContain("import { defineConfig as dc } from 'vite'");
    });

    it('should consolidate duplicate imports', async () => {
      fs.writeFileSync(
        testFile,
        `import { defineConfig } from 'vite';
import { mergeConfig } from 'vite';
export default defineConfig({});`
      );

      const editor = ViteConfigEditor.open(testFile);
      editor.consolidateImports();

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content.match(/from 'vite'/g)?.length).toBe(1);
      expect(content).toContain('defineConfig');
      expect(content).toContain('mergeConfig');
    });
  });

  describe('defineConfig shapes', () => {
    it('should detect defineConfig with alias', async () => {
      fs.writeFileSync(
        testFile,
        `import { defineConfig as dc } from 'vite';
export default dc({ plugins: [] });`
      );

      const editor = ViteConfigEditor.open(testFile);
      // Should not throw or re-wrap
      editor.ensureDefineConfigWrap();

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content).toContain('dc({');
      expect(content).not.toContain('dc(dc({'); // No double wrapping
    });

    it('should wrap plain object literal', async () => {
      fs.writeFileSync(testFile, 'export default { plugins: [] };');

      const editor = ViteConfigEditor.open(testFile);
      editor.ensureDefineConfigWrap();

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content).toContain('defineConfig({');
      expect(content).toContain("import { defineConfig } from 'vite'");
    });

    it('should handle already wrapped config', async () => {
      fs.writeFileSync(
        testFile,
        `import { defineConfig } from 'vite';
export default defineConfig({ plugins: [] });`
      );

      const editor = ViteConfigEditor.open(testFile);
      editor.ensureDefineConfigWrap();

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content.match(/defineConfig\(/g)?.length).toBe(1);
    });
  });

  describe('Plugin Management', () => {
    it('should not duplicate plugins with different local names', async () => {
      fs.writeFileSync(
        testFile,
        `import myReact from '@vitejs/plugin-react';
export default { plugins: [myReact()] };`
      );

      const editor = ViteConfigEditor.open(testFile);
      editor.ensurePluginCall({
        from: '@vitejs/plugin-react',
        callee: 'react',
        importKind: 'default',
      });

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content.match(/myReact\(\)/g)?.length).toBe(1);
      expect(content).not.toContain('react()');
    });

    it('should add plugin with arguments', async () => {
      fs.writeFileSync(testFile, 'export default { plugins: [] };');

      const editor = ViteConfigEditor.open(testFile);
      editor.ensurePluginCall({
        from: '@vitejs/plugin-vue',
        callee: 'vue',
        args: { jsx: true },
        importKind: 'default',
      });

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content).toContain('vue(');
      expect(content).toContain('jsx');
      expect(content).toContain('true');
    });

    it('should remove plugin calls', async () => {
      fs.writeFileSync(
        testFile,
        `import react from '@vitejs/plugin-react';
export default { plugins: [react()] };`
      );

      const editor = ViteConfigEditor.open(testFile);
      editor.removePluginCall('react');

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content).not.toContain('react()');
      expect(content).toContain('plugins: []');
    });

    it('should ensure plugin options object', async () => {
      fs.writeFileSync(
        testFile,
        `import vue from '@vitejs/plugin-vue';
export default { plugins: [vue()] };`
      );

      const editor = ViteConfigEditor.open(testFile);
      const options = editor.ensurePluginOptions('vue');
      expect(options).toBeDefined();

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content).toContain('vue({})');
    });
  });

  describe('Object/Array Handling', () => {
    it('should handle string-literal keys', async () => {
      fs.writeFileSync(
        testFile,
        "export default { 'server': { port: 3000 } };"
      );

      const editor = ViteConfigEditor.open(testFile);
      editor.setProperty('server.host', "'localhost'");

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content).toContain('localhost');
      expect(content.match(/server/g)?.length).toBe(1); // No duplicate
    });

    it('should handle array uniqueness with different quoting', async () => {
      fs.writeFileSync(
        testFile,
        "export default { resolve: { extensions: ['.js'] } };"
      );

      const editor = ViteConfigEditor.open(testFile);
      editor.addUniqueStringToArray('resolve.extensions', '.js');
      editor.addUniqueStringToArray('resolve.extensions', '.ts');

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content.match(/\.js/g)?.length).toBe(1);
      expect(content).toContain('.ts');
    });

    it('should support nested paths in plugin array args', async () => {
      fs.writeFileSync(
        testFile,
        `import laravel from 'laravel-vite-plugin';
export default { 
  plugins: [
    laravel({ 
      build: {
        input: ['app.css']
      }
    })
  ] 
};`
      );

      const editor = ViteConfigEditor.open(testFile);
      editor.addToPluginArrayArg('laravel', 'build.input', 'app.js');

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content).toContain('app.js');
      expect(content).toContain('build');
    });

    it('should support anchor-based insertion', async () => {
      fs.writeFileSync(
        testFile,
        `import laravel from 'laravel-vite-plugin';
export default { 
  plugins: [
    laravel({ 
      input: ['app.css', 'admin.css']
    })
  ] 
};`
      );

      const editor = ViteConfigEditor.open(testFile);
      editor.addToPluginArrayArg('laravel', 'input', 'app.js', {
        after: 'app.css',
      });

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      const indexAppCss = content.indexOf('app.css');
      const indexAppJs = content.indexOf('app.js');
      const indexAdminCss = content.indexOf('admin.css');

      expect(indexAppCss).toBeLessThan(indexAppJs);
      expect(indexAppJs).toBeLessThan(indexAdminCss);
    });
  });

  describe('Property Setters', () => {
    it('should set string properties', async () => {
      fs.writeFileSync(testFile, 'export default {};');

      const editor = ViteConfigEditor.open(testFile);
      editor.setString('base', '/app/');

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content).toContain("base: '/app/'");
    });

    it('should set boolean properties', async () => {
      fs.writeFileSync(testFile, 'export default {};');

      const editor = ViteConfigEditor.open(testFile);
      editor.setBoolean('build.sourcemap', true);

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content).toContain('sourcemap: true');
    });

    it('should set number properties', async () => {
      fs.writeFileSync(testFile, 'export default {};');

      const editor = ViteConfigEditor.open(testFile);
      editor.setNumber('server.port', 5173);

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content).toContain('port: 5173');
    });

    it('should merge objects', async () => {
      fs.writeFileSync(testFile, 'export default {};');

      const editor = ViteConfigEditor.open(testFile);
      editor.mergeObject('resolve', {
        alias: {
          '@': '/src',
        },
      });

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content).toContain('resolve:');
      expect(content).toContain('alias:');
      expect(content).toContain('@');
    });
  });

  describe('Formatting Options', () => {
    it('should preserve EOL style by default', async () => {
      const contentWithCRLF = 'export default {};\r\n';
      fs.writeFileSync(testFile, contentWithCRLF);

      const editor = ViteConfigEditor.open(testFile);
      editor.setString('test', 'value');
      await editor.save();

      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content).toContain('\r\n');
    });

    it('should apply formatting when requested', async () => {
      fs.writeFileSync(
        testFile,
        "export default {test:'value',   foo:  'bar'};"
      );

      const editor = ViteConfigEditor.open(testFile);
      await editor.save({ format: true });

      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content).toContain('test: ');
      expect(content).toContain('foo: ');
    });

    it('should organize imports when requested', async () => {
      fs.writeFileSync(
        testFile,
        `import { z } from 'zod';
import { a } from 'alpha';
export default {};`
      );

      const editor = ViteConfigEditor.open(testFile);
      await editor.save({ organizeImports: true });

      const content = fs.readFileSync(testFile, 'utf-8');
      const indexAlpha = content.indexOf('alpha');
      const indexZod = content.indexOf('zod');
      expect(indexAlpha).toBeLessThan(indexZod);
    });
  });

  describe('Error Handling', () => {
    it('should provide clear error for missing file', () => {
      const nonExistent = path.join(tempDir, 'missing.ts');

      expect(() => {
        ViteConfigEditor.open(nonExistent);
      }).toThrow(/Cannot find config file/);
    });

    it('should provide helpful error messages', () => {
      fs.writeFileSync(
        testFile,
        `const config = {};
export default config;`
      );

      const editor = ViteConfigEditor.open(testFile);

      expect(() => {
        editor.ensureDefineConfigWrap();
      }).toThrow(/Unsupported default export shape/);
    });

    it('should handle plugin not found gracefully', () => {
      fs.writeFileSync(testFile, 'export default { plugins: [] };');

      const editor = ViteConfigEditor.open(testFile);

      expect(() => {
        editor.addToPluginArrayArg('nonexistent', 'input', 'test.js');
      }).toThrow(/Plugin nonexistent not found/);
    });
  });

  describe('Idempotency', () => {
    it('should be idempotent for ensurePluginCall', async () => {
      fs.writeFileSync(testFile, 'export default { plugins: [] };');

      const editor = ViteConfigEditor.open(testFile);
      const spec: PluginSpec = {
        from: '@vitejs/plugin-react',
        callee: 'react',
        importKind: 'default',
      };

      editor.ensurePluginCall(spec);
      editor.ensurePluginCall(spec);
      editor.ensurePluginCall(spec);

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content.match(/react\(\)/g)?.length).toBe(1);
    });

    it('should be idempotent for property setting', async () => {
      fs.writeFileSync(testFile, 'export default {};');

      const editor = ViteConfigEditor.open(testFile);
      editor.setString('base', '/app/');
      editor.setString('base', '/app/');

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content.match(/base:/g)?.length).toBe(1);
    });

    it('should be idempotent for array additions', async () => {
      fs.writeFileSync(
        testFile,
        'export default { resolve: { extensions: [] } };'
      );

      const editor = ViteConfigEditor.open(testFile);
      editor.addUniqueStringToArray('resolve.extensions', '.js');
      editor.addUniqueStringToArray('resolve.extensions', '.js');
      editor.addUniqueStringToArray('resolve.extensions', '.js');

      await editor.save();
      const content = fs.readFileSync(testFile, 'utf-8');
      expect(content.match(/\.js/g)?.length).toBe(1);
    });
  });

  describe('Type Exports', () => {
    it('should export PluginSpec type', () => {
      const spec: PluginSpec = {
        from: '@vitejs/plugin-react',
        callee: 'react',
        argsText: '()',
        importKind: 'default',
        importAlias: 'customReact',
        args: { jsx: true },
      };

      expect(spec).toBeDefined();
      expect(spec.from).toBe('@vitejs/plugin-react');
    });

    it('should export FormatOptions type', () => {
      const options: FormatOptions = {
        format: true,
        organizeImports: true,
        preserveEOL: false,
      };

      expect(options).toBeDefined();
      expect(options.format).toBe(true);
    });
  });
});

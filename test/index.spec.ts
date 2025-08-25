import { ViteConfigEditor, PluginSpec } from '../src';

describe('ViteConfigEditor', () => {
  describe('PluginSpec type', () => {
    it('should allow valid plugin specifications', () => {
      const pluginSpec: PluginSpec = {
        from: '@vitejs/plugin-react',
        callee: 'react',
        argsText: '()',
        importKind: 'default',
      };

      expect(pluginSpec).toBeDefined();
      expect(pluginSpec.from).toBe('@vitejs/plugin-react');
    });
  });

  describe('ViteConfigEditor class', () => {
    it('should be defined and exportable', () => {
      expect(ViteConfigEditor).toBeDefined();
      expect(typeof ViteConfigEditor.open).toBe('function');
    });
  });
});

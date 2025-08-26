import { Node, Project, QuoteKind, SourceFile, SyntaxKind } from 'ts-morph';

export type PluginSpec = {
  /** Module specifier providing the plugin (e.g. "@vitejs/plugin-react") */
  from: string;
  /** The local callee identifier to invoke (e.g. `react` for `react()` ) */
  callee: string;
  /** Arguments text, including parentheses, e.g. `({})`, `(options)`, or `()` */
  argsText?: string; // default: ()
  /** How to import the callee. Default is 'default' for Vite plugins like plugin-react */
  importKind?: 'default' | 'named';
  /** Desired alias for the import (if different from callee) */
  importAlias?: string;
  /** Arguments as object/value with writer function instead of raw text */
  args?: any;
};

export type FormatOptions = {
  /** Whether to format the file (default: false for minimal formatting) */
  format?: boolean;
  /** Whether to organize imports (default: false) */
  organizeImports?: boolean;
  /** Preserve existing EOL style (default: true) */
  preserveEOL?: boolean;
};

export class ViteConfigEditor {
  private project: Project;
  private file: SourceFile;
  private originalEOL: string;

  static open(filePath: string): ViteConfigEditor {
    const project = new Project({
      useInMemoryFileSystem: false,
      skipAddingFilesFromTsConfig: true,
      manipulationSettings: {
        quoteKind: QuoteKind.Single,
        usePrefixAndSuffixTextForRename: false,
      },
    });

    const file = project.addSourceFileAtPathIfExists(filePath);
    if (!file) {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const path = require('path') as typeof import('path');
      throw new Error(
        `Cannot find config file at: ${filePath}\n` +
          `Working directory: ${process.cwd()}\n` +
          `Suggested path: ${path.resolve(filePath)}`
      );
    }
    return new ViteConfigEditor(project, file);
  }

  private constructor(project: Project, file: SourceFile) {
    this.project = project;
    this.file = file;
    // Preserve original EOL style
    const text = file.getFullText();
    this.originalEOL = text.includes('\r\n') ? '\r\n' : '\n';
  }

  /** Ensure `export default defineConfig({...})` and import { defineConfig } from 'vite' */
  ensureDefineConfigWrap(): ViteConfigEditor {
    const exported = this.getDefaultExportExpr();

    // Ensure defineConfig import and get the actual local name
    const defineConfigName = this.getOrEnsureNamedImport(
      'vite',
      'defineConfig'
    );

    if (exported && Node.isObjectLiteralExpression(exported)) {
      // Wrap object with defineConfig(object)
      exported.replaceWithText(`${defineConfigName}(${exported.getText()})`);
      return this;
    }

    // Check if it's already defineConfig(...) - handle aliases
    if (
      exported &&
      Node.isCallExpression(exported) &&
      exported.getExpression().getText() === defineConfigName
    ) {
      return this;
    }

    throw new Error(
      `Unsupported default export shape. Expected object literal or ${defineConfigName}({...}).\n` +
        `File: ${this.file.getFilePath()}\n` +
        `Example: export default ${defineConfigName}({ plugins: [] })`
    );
  }

  /** Ensure a default import: `import local from 'from'`. Returns the actual local identifier. */
  ensureDefaultImport(from: string, desiredLocal: string): string {
    const existing = this.file
      .getImportDeclarations()
      .find(id => id.getModuleSpecifierValue() === from);

    if (existing) {
      const def = existing.getDefaultImport();
      if (!def) {
        existing.setDefaultImport(desiredLocal);
        return desiredLocal;
      } else {
        // Return the existing default import name
        return def.getText();
      }
    }

    this.file.addImportDeclaration({
      moduleSpecifier: from,
      defaultImport: desiredLocal,
    });
    return desiredLocal;
  }

  /** Ensure a named import: `import { name as alias } from 'from'`. Returns the actual local identifier. */
  ensureNamedImport(from: string, name: string, alias?: string): string {
    return this.getOrEnsureNamedImport(from, name, alias);
  }

  /** Get or ensure a named import, returning the actual local identifier (alias or name) */
  private getOrEnsureNamedImport(
    from: string,
    name: string,
    desiredAlias?: string
  ): string {
    const existing = this.file
      .getImportDeclarations()
      .find(id => id.getModuleSpecifierValue() === from);

    if (!existing) {
      this.file.addImportDeclaration({
        moduleSpecifier: from,
        namedImports: [{ name, alias: desiredAlias }],
      });
      return desiredAlias || name;
    }

    // Check if the named import already exists
    const existingImport = existing.getNamedImports().find(ni => {
      const n = ni.getNameNode().getText();
      return n === name;
    });

    if (existingImport) {
      // Return the existing alias or name
      const alias = existingImport.getAliasNode()?.getText();
      return alias || name;
    }

    // Add the import
    existing.addNamedImport({ name, alias: desiredAlias });
    return desiredAlias || name;
  }

  /** Add a plugin call into `plugins: []` if it's missing. Also ensures import exists. */
  ensurePluginCall(spec: PluginSpec): ViteConfigEditor {
    // Resolve the actual local identifier for the import
    let localIdentifier: string;
    if (spec.importKind === 'named') {
      localIdentifier = this.getOrEnsureNamedImport(
        spec.from,
        spec.callee,
        spec.importAlias
      );
    } else {
      // default import
      localIdentifier = this.ensureDefaultImport(
        spec.from,
        spec.importAlias || spec.callee
      );
    }

    const obj = this.getExportedConfigObject();
    const pluginsProp = this.ensureObjectProperty(obj, ['plugins'], () => '[]');

    if (!Node.isArrayLiteralExpression(pluginsProp.getInitializerOrThrow())) {
      const init = pluginsProp.getInitializer();
      pluginsProp.setInitializer(`[${init?.getText() ?? ''}]`);
    }

    const arr = pluginsProp.getInitializerIfKindOrThrow(
      SyntaxKind.ArrayLiteralExpression
    );

    // Check if plugin already exists using the resolved identifier
    const already = arr.getElements().some(el => {
      if (!Node.isCallExpression(el)) return false;
      const callee = el.getExpression();
      return Node.isIdentifier(callee) && callee.getText() === localIdentifier;
    });

    if (!already) {
      const argsText =
        spec.argsText ?? (spec.args ? this.serializeArgs(spec.args) : '()');
      arr.addElement(`${localIdentifier}${argsText}`);
    }

    return this;
  }

  /** Helper to serialize plugin arguments */
  private serializeArgs(args: unknown): string {
    if (typeof args === 'object' && args !== null) {
      return `(${JSON.stringify(args, null, 2)})`;
    }
    return '()';
  }

  /**
   * Set/merge a property under the exported config object.
   * path: dot-separated (e.g. "server.port", "resolve.alias").
   * valueText: any valid TS expression as text (we do not stringify on your behalf).
   */
  setProperty(path: string, valueText: string): ViteConfigEditor {
    const keys = path.split('.').filter(Boolean);
    const obj = this.getExportedConfigObject();

    // Only ensure parent path if there are multiple levels
    if (keys.length > 1) {
      this.ensureObjectProperty(
        obj,
        keys.slice(0, -1),
        () => '{}' /* container */
      );
    }

    const prop = this.ensureObjectProperty(obj, keys, () => valueText);
    // If it existed, overwrite the initializer
    if (prop.getInitializer()) prop.setInitializer(valueText);
    return this;
  }

  /** Set a string property value */
  setString(path: string, value: string): ViteConfigEditor {
    return this.setProperty(path, `'${value}'`);
  }

  /** Set a boolean property value */
  setBoolean(path: string, value: boolean): ViteConfigEditor {
    return this.setProperty(path, value.toString());
  }

  /** Set a number property value */
  setNumber(path: string, value: number): ViteConfigEditor {
    return this.setProperty(path, value.toString());
  }

  /** Merge an object into a property path */
  mergeObject(path: string, object: unknown): ViteConfigEditor {
    const valueText = JSON.stringify(object, null, 2);
    return this.setProperty(path, valueText);
  }

  /** Ensure an array contains a unique string literal item. */
  addUniqueStringToArray(path: string, literal: string): ViteConfigEditor {
    const keys = path.split('.').filter(Boolean);
    const obj = this.getExportedConfigObject();
    const prop = this.ensureObjectProperty(obj, keys, () => '[]');

    const arr = prop.getInitializerIfKindOrThrow(
      SyntaxKind.ArrayLiteralExpression
    );

    // Compare against actual string literal nodes (normalize quotes)
    // eslint-disable-next-line no-useless-escape
    const normalizedLiteral = literal.replace(/['\"`]/g, '');
    const exists = arr.getElements().some(el => {
      if (Node.isStringLiteral(el)) {
        return el.getLiteralValue() === normalizedLiteral;
      }
      // Fallback for non-literal elements
      // eslint-disable-next-line no-useless-escape
      return el.getText().replace(/['\"`]/g, '') === normalizedLiteral;
    });

    if (!exists) arr.addElement(`'${literal}'`);
    return this;
  }

  /**
   * Add a string to an array within a plugin call's arguments
   * @param pluginName - The plugin identifier (e.g. 'laravel')
   * @param argPath - Path within the argument object, supports dot notation (e.g. 'build.input')
   * @param value - The string value to add
   * @param options - Optional settings for insertion
   */
  addToPluginArrayArg(
    pluginName: string,
    argPath: string,
    value: string,
    options?: { after?: string; before?: string }
  ): ViteConfigEditor {
    const obj = this.getExportedConfigObject();
    const pluginsProp = this.ensureObjectProperty(obj, ['plugins'], () => '[]');
    const arr = pluginsProp.getInitializerIfKindOrThrow(
      SyntaxKind.ArrayLiteralExpression
    );

    // Find the plugin call - check all possible import aliases
    const pluginCall = this.findPluginCall(arr, pluginName);

    if (!pluginCall || !Node.isCallExpression(pluginCall)) {
      throw new Error(`Plugin ${pluginName} not found in plugins array`);
    }

    // Get the first argument (assuming object literal)
    const [arg] = pluginCall.getArguments();
    if (!arg || !Node.isObjectLiteralExpression(arg)) {
      throw new Error(`Plugin ${pluginName} doesn't have an object argument`);
    }

    // Navigate to the array property (support dot notation)
    const argKeys = argPath.split('.').filter(Boolean);
    const inputProp = this.ensurePluginOption(arg, argKeys, () => '[]');

    const inputArray = inputProp.getInitializerIfKindOrThrow(
      SyntaxKind.ArrayLiteralExpression
    );

    // Check if value already exists (compare string literals properly)
    // eslint-disable-next-line no-useless-escape
    const normalizedValue = value.replace(/['\"`]/g, '');
    const exists = inputArray.getElements().some(el => {
      if (Node.isStringLiteral(el)) {
        return el.getLiteralValue() === normalizedValue;
      }
      return el.getText().replace(/['"]/g, '').includes(normalizedValue);
    });

    if (!exists) {
      // Handle anchoring if specified
      if (options?.after || options?.before) {
        const elements = inputArray.getElements();
        const anchorText = (options.after || options.before) as string;
        const anchorIndex = elements.findIndex(el =>
          el.getText().includes(anchorText)
        );

        if (anchorIndex !== -1) {
          const insertIndex = options.after ? anchorIndex + 1 : anchorIndex;
          inputArray.insertElement(insertIndex, `'${value}'`);
        } else {
          inputArray.addElement(`'${value}'`);
        }
      } else {
        inputArray.addElement(`'${value}'`);
      }
    }

    return this;
  }

  /** Find a plugin call by name in the plugins array */
  private findPluginCall(
    arr: import('ts-morph').ArrayLiteralExpression,
    pluginName: string
  ): import('ts-morph').CallExpression | undefined {
    // First try direct match
    const directMatch = arr.getElements().find(el => {
      if (!Node.isCallExpression(el)) return false;
      const callee = el.getExpression();
      return Node.isIdentifier(callee) && callee.getText() === pluginName;
    });

    if (directMatch && Node.isCallExpression(directMatch)) {
      return directMatch;
    }

    // Try to find by looking at imports to handle aliases
    const imports = this.file.getImportDeclarations();
    for (const el of arr.getElements()) {
      if (!Node.isCallExpression(el)) continue;
      const callee = el.getExpression();
      if (!Node.isIdentifier(callee)) continue;

      const calleeText = callee.getText();

      // Check if this callee is an import that matches what we're looking for
      for (const imp of imports) {
        // Check default import
        const def = imp.getDefaultImport();
        if (def && def.getText() === calleeText) {
          // Check if this import is for the plugin we want
          const moduleSpec = imp.getModuleSpecifierValue();
          if (moduleSpec.includes(pluginName)) {
            return el;
          }
        }

        // Check named imports
        for (const named of imp.getNamedImports()) {
          const localName =
            named.getAliasNode()?.getText() || named.getNameNode().getText();
          if (localName === calleeText) {
            const importedName = named.getNameNode().getText();
            if (importedName === pluginName || localName === pluginName) {
              return el;
            }
          }
        }
      }
    }

    return undefined;
  }

  /** Ensure a plugin option exists in a plugin's argument object */
  private ensurePluginOption(
    obj: import('ts-morph').ObjectLiteralExpression,
    path: string[],
    defaultInitializerText: () => string
  ): import('ts-morph').PropertyAssignment {
    let current = obj;
    let propDecl: import('ts-morph').PropertyAssignment | undefined;

    for (let i = 0; i < path.length; i++) {
      const key = path[i];
      const isLeaf = i === path.length - 1;

      const existing = current
        .getProperties()
        .find(
          p =>
            Node.isPropertyAssignment(p) &&
            (Node.isIdentifier(p.getNameNode()) ||
              Node.isStringLiteral(p.getNameNode())) &&
            p.getName() === key
        ) as import('ts-morph').PropertyAssignment | undefined;

      if (!existing) {
        // create
        const init = isLeaf ? defaultInitializerText() : '{}';
        propDecl = current.addPropertyAssignment({
          name: key,
          initializer: init,
        });
        if (!isLeaf) {
          current = propDecl.getInitializerIfKindOrThrow(
            SyntaxKind.ObjectLiteralExpression
          );
        }
      } else {
        // use existing
        propDecl = existing;
        if (!isLeaf) {
          // Ensure it's an object, otherwise convert
          const init = existing.getInitializer();
          if (!init || !Node.isObjectLiteralExpression(init)) {
            existing.setInitializer('{}');
          }
          current = existing.getInitializerIfKindOrThrow(
            SyntaxKind.ObjectLiteralExpression
          );
        }
      }
    }

    if (!propDecl) throw new Error('ensurePluginOption: empty path');
    return propDecl;
  }

  /** Remove a plugin call from the plugins array */
  removePluginCall(pluginName: string): ViteConfigEditor {
    const obj = this.getExportedConfigObject();
    const pluginsProp = obj.getProperty('plugins');

    if (!pluginsProp || !Node.isPropertyAssignment(pluginsProp)) {
      return this; // No plugins array, nothing to remove
    }

    const arr = pluginsProp.getInitializerIfKind(
      SyntaxKind.ArrayLiteralExpression
    );
    if (!arr) return this;

    const pluginCall = this.findPluginCall(arr, pluginName);
    if (pluginCall) {
      const index = arr.getElements().indexOf(pluginCall);
      if (index !== -1) {
        arr.removeElement(index);
      }
    }

    return this;
  }

  /** Ensure plugin options object exists (get or create the first argument object for a plugin call) */
  ensurePluginOptions(
    pluginName: string
  ): import('ts-morph').ObjectLiteralExpression {
    const obj = this.getExportedConfigObject();
    const pluginsProp = this.ensureObjectProperty(obj, ['plugins'], () => '[]');
    const arr = pluginsProp.getInitializerIfKindOrThrow(
      SyntaxKind.ArrayLiteralExpression
    );

    const pluginCall = this.findPluginCall(arr, pluginName);
    if (!pluginCall) {
      throw new Error(`Plugin ${pluginName} not found in plugins array`);
    }

    const [arg] = pluginCall.getArguments();
    if (!arg) {
      // Add empty object as first argument
      pluginCall.addArgument('{}');
      return pluginCall.getArguments()[0] as import('ts-morph').ObjectLiteralExpression;
    }

    if (!Node.isObjectLiteralExpression(arg)) {
      throw new Error(
        `Plugin ${pluginName} first argument is not an object literal`
      );
    }

    return arg;
  }

  /** Persist edits to disk with configurable formatting. */
  async save(options: FormatOptions = {}): Promise<ViteConfigEditor> {
    const {
      format = false,
      organizeImports = false,
      preserveEOL = true,
    } = options;

    if (format) {
      this.file.formatText({ indentSize: 2, convertTabsToSpaces: true });
    }

    if (organizeImports) {
      this.file.organizeImports();
    }

    // Preserve EOL style if requested
    if (preserveEOL) {
      const text = this.file.getFullText();
      const currentEOL = text.includes('\r\n') ? '\r\n' : '\n';
      if (currentEOL !== this.originalEOL) {
        const newText =
          this.originalEOL === '\r\n'
            ? text.replace(/\n/g, '\r\n')
            : text.replace(/\r\n/g, '\n');
        this.file.replaceWithText(newText);
      }
    }

    await this.project.save();
    return this;
  }

  // ----------------------- internals -----------------------

  /** Returns the default export expression node */
  private getDefaultExportExpr() {
    const exp = this.file.getExportAssignments()[0];
    if (!exp) return undefined;
    const expr = exp.getExpression();
    return expr;
  }

  /** Returns the exported config object literal, or throws */
  private getExportedConfigObject() {
    const exported = this.getDefaultExportExpr();
    if (!exported) {
      throw new Error(
        'No default export found in config file.\n' +
          `File: ${this.file.getFilePath()}\n` +
          'Example: export default defineConfig({ plugins: [] })'
      );
    }

    if (Node.isCallExpression(exported)) {
      const callee = exported.getExpression().getText();
      // Check if it's defineConfig or an alias
      const imports = this.file.getImportDeclarations();
      let isDefineConfig = false;

      // Direct check
      if (callee === 'defineConfig') {
        isDefineConfig = true;
      } else {
        // Check for aliased defineConfig
        for (const imp of imports) {
          if (imp.getModuleSpecifierValue() === 'vite') {
            const namedImport = imp
              .getNamedImports()
              .find(ni => ni.getNameNode().getText() === 'defineConfig');
            if (namedImport) {
              const alias = namedImport.getAliasNode()?.getText();
              if (alias === callee || (!alias && callee === 'defineConfig')) {
                isDefineConfig = true;
                break;
              }
            }
          }
        }
      }

      if (isDefineConfig) {
        const [arg] = exported.getArguments();
        if (arg && Node.isObjectLiteralExpression(arg)) return arg;
      }
    } else if (Node.isObjectLiteralExpression(exported)) {
      return exported;
    }

    throw new Error(
      'Unsupported export shape. Expected `export default defineConfig({...})` or `export default {...}`.\n' +
        `File: ${this.file.getFilePath()}\n` +
        `Found: ${exported.getKindName()}`
    );
  }

  /**
   * Ensure an object (and parents) exists along a path, creating `{}` containers as needed.
   * Returns the final property declaration node.
   */
  private ensureObjectProperty(
    root: import('ts-morph').ObjectLiteralExpression,
    path: string[],
    defaultInitializerText: () => string
  ) {
    let current = root;
    let propDecl: import('ts-morph').PropertyAssignment | undefined;

    for (let i = 0; i < path.length; i++) {
      const key = path[i];
      const isLeaf = i === path.length - 1;

      const existing = current
        .getProperties()
        .find(
          p =>
            Node.isPropertyAssignment(p) &&
            ((Node.isIdentifier(p.getNameNode()) && p.getName() === key) ||
              (Node.isStringLiteral(p.getNameNode()) && p.getName() === key))
        ) as import('ts-morph').PropertyAssignment | undefined;

      if (!existing) {
        // create
        const init = isLeaf ? defaultInitializerText() : '{}';
        propDecl = current.addPropertyAssignment({
          name: key,
          initializer: init,
        });
        if (!isLeaf) {
          current = propDecl.getInitializerIfKindOrThrow(
            SyntaxKind.ObjectLiteralExpression
          );
        }
      } else {
        // use existing
        propDecl = existing;
        if (!isLeaf) {
          // Ensure it's an object, otherwise convert (with option for non-destructive)
          const init = existing.getInitializer();
          if (!init || !Node.isObjectLiteralExpression(init)) {
            existing.setInitializer('{}');
          }
          current = existing.getInitializerIfKindOrThrow(
            SyntaxKind.ObjectLiteralExpression
          );
        }
      }
    }

    if (!propDecl) throw new Error('ensureObjectProperty: empty path');
    return propDecl;
  }

  /** Consolidate duplicate import declarations from the same module */
  consolidateImports(): ViteConfigEditor {
    const importsMap = new Map<
      string,
      import('ts-morph').ImportDeclaration[]
    >();

    // Group imports by module
    for (const imp of this.file.getImportDeclarations()) {
      const moduleSpec = imp.getModuleSpecifierValue();
      if (!importsMap.has(moduleSpec)) {
        importsMap.set(moduleSpec, []);
      }
      const arr = importsMap.get(moduleSpec);
      if (arr) arr.push(imp);
    }

    // Consolidate duplicates
    for (const [, imports] of importsMap.entries()) {
      if (imports.length <= 1) continue;

      // Keep the first, merge others into it
      const [first, ...rest] = imports;

      for (const imp of rest) {
        // Merge default import
        const def = imp.getDefaultImport();
        if (def && !first.getDefaultImport()) {
          first.setDefaultImport(def.getText());
        }

        // Merge named imports
        for (const named of imp.getNamedImports()) {
          const name = named.getNameNode().getText();
          const alias = named.getAliasNode()?.getText();

          // Check if already exists
          const exists = first.getNamedImports().some(ni => {
            const n = ni.getNameNode().getText();
            const a = ni.getAliasNode()?.getText();
            return n === name && a === alias;
          });

          if (!exists) {
            first.addNamedImport({ name, alias });
          }
        }

        // Remove the duplicate
        imp.remove();
      }
    }

    return this;
  }
}

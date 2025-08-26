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
};

export class ViteConfigEditor {
  private project: Project;
  private file: SourceFile;

  static open(filePath: string): ViteConfigEditor {
    const project = new Project({
      useInMemoryFileSystem: false,
      skipAddingFilesFromTsConfig: true,
      manipulationSettings: {
        quoteKind: QuoteKind.Single,
        usePrefixAndSuffixTextForRename: false,
      },
    });

    const file = project.addSourceFileAtPath(filePath);
    return new ViteConfigEditor(project, file);
  }

  private constructor(project: Project, file: SourceFile) {
    this.project = project;
    this.file = file;
  }

  /** Ensure `export default defineConfig({...})` and import { defineConfig } from 'vite' */
  ensureDefineConfigWrap(): ViteConfigEditor {
    const exported = this.getDefaultExportExpr();

    // Ensure defineConfig import
    this.ensureNamedImport('vite', 'defineConfig');

    if (exported && Node.isObjectLiteralExpression(exported)) {
      // Wrap object with defineConfig(object)
      exported.replaceWithText(`defineConfig(${exported.getText()})`);
      return this;
    }

    // If it's already defineConfig(...), nothing to do
    if (
      exported &&
      Node.isCallExpression(exported) &&
      exported.getExpression().getText() === 'defineConfig'
    ) {
      return this;
    }

    throw new Error(
      'Unsupported default export shape. Expected object literal or defineConfig({...}).'
    );
  }

  /** Ensure a default import: `import local from 'from'` */
  ensureDefaultImport(from: string, local: string): ViteConfigEditor {
    const existing = this.file
      .getImportDeclarations()
      .find(id => id.getModuleSpecifierValue() === from);

    if (existing) {
      const def = existing.getDefaultImport();
      if (!def) {
        existing.setDefaultImport(local);
      } else if (def.getText() !== local) {
        // Keep existing default, add an additional named import with alias instead
        existing.addNamedImport({ name: local, alias: local });
      }
      return this;
    }

    this.file.addImportDeclaration({
      moduleSpecifier: from,
      defaultImport: local,
    });
    return this;
  }

  /** Ensure a named import: `import { name as alias } from 'from'` */
  ensureNamedImport(
    from: string,
    name: string,
    alias?: string
  ): ViteConfigEditor {
    const existing = this.file
      .getImportDeclarations()
      .find(id => id.getModuleSpecifierValue() === from);

    if (!existing) {
      this.file.addImportDeclaration({
        moduleSpecifier: from,
        namedImports: [{ name, alias }],
      });
      return this;
    }

    const has = existing.getNamedImports().some(ni => {
      const n = ni.getNameNode().getText();
      const a = ni.getAliasNode()?.getText();
      return n === name && (alias ? a === alias : true);
    });

    if (!has) existing.addNamedImport({ name, alias });
    return this;
  }

  /** Add a plugin call into `plugins: []` if it's missing. Also ensures import exists. */
  ensurePluginCall(spec: PluginSpec): ViteConfigEditor {
    const argsText = spec.argsText ?? '()';

    // Ensure import first
    if (spec.importKind === 'named') {
      this.ensureNamedImport(spec.from, spec.callee);
    } else {
      // default import by default
      this.ensureDefaultImport(spec.from, spec.callee);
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

    const already = arr.getElements().some(el => {
      if (!Node.isCallExpression(el)) return false;
      const callee = el.getExpression();
      return Node.isIdentifier(callee) && callee.getText() === spec.callee;
    });

    if (!already) {
      arr.addElement(`${spec.callee}${argsText}`);
    }

    return this;
  }

  /**
   * Set/merge a property under the exported config object.
   * path: dot-separated (e.g. "server.port", "resolve.alias").
   * valueText: any valid TS expression as text (we do not stringify on your behalf).
   */
  setProperty(path: string, valueText: string): ViteConfigEditor {
    const keys = path.split('.').filter(Boolean);
    const obj = this.getExportedConfigObject();
    this.ensureObjectProperty(
      obj,
      keys.slice(0, -1),
      () => '{}' /* container */
    );
    const prop = this.ensureObjectProperty(obj, keys, () => valueText);
    // If it existed, overwrite the initializer
    if (prop.getInitializer()) prop.setInitializer(valueText);
    return this;
  }

  /** Ensure an array contains a unique string literal item. */
  addUniqueStringToArray(path: string, literal: string): ViteConfigEditor {
    const keys = path.split('.').filter(Boolean);
    const obj = this.getExportedConfigObject();
    const prop = this.ensureObjectProperty(obj, keys, () => '[]');

    const arr = prop.getInitializerIfKindOrThrow(
      SyntaxKind.ArrayLiteralExpression
    );

    const exists = arr
      .getElements()
      .some(el => el.getText().replace(/['"]/g, '') === literal);

    if (!exists) arr.addElement(`'${literal}'`);
    return this;
  }

  /**
   * Add a string to an array within a plugin call's arguments
   * @param pluginName - The plugin identifier (e.g. 'laravel')
   * @param argPath - Path within the argument object (e.g. 'input')
   * @param value - The string value to add
   */
  addToPluginArrayArg(
    pluginName: string,
    argPath: string,
    value: string
  ): ViteConfigEditor {
    const obj = this.getExportedConfigObject();
    const pluginsProp = this.ensureObjectProperty(obj, ['plugins'], () => '[]');
    const arr = pluginsProp.getInitializerIfKindOrThrow(
      SyntaxKind.ArrayLiteralExpression
    );

    // Find the plugin call
    const pluginCall = arr.getElements().find(el => {
      if (!Node.isCallExpression(el)) return false;
      const callee = el.getExpression();
      return Node.isIdentifier(callee) && callee.getText() === pluginName;
    });

    if (!pluginCall || !Node.isCallExpression(pluginCall)) {
      throw new Error(`Plugin ${pluginName} not found`);
    }

    // Get the first argument (assuming object literal)
    const [arg] = pluginCall.getArguments();
    if (!arg || !Node.isObjectLiteralExpression(arg)) {
      throw new Error(`Plugin ${pluginName} doesn't have an object argument`);
    }

    // Navigate to the array property
    const inputProp = arg.getProperty(argPath);
    if (!inputProp || !Node.isPropertyAssignment(inputProp)) {
      throw new Error(`Property ${argPath} not found in ${pluginName} plugin`);
    }

    const inputArray = inputProp.getInitializerIfKindOrThrow(
      SyntaxKind.ArrayLiteralExpression
    );

    // Check if value already exists
    const exists = inputArray
      .getElements()
      .some(el => el.getText().includes(value));

    if (!exists) {
      // Find position after app.css for better organization
      const elements = inputArray.getElements();
      const appCssIndex = elements.findIndex(el =>
        el.getText().includes('app.css')
      );

      if (appCssIndex !== -1) {
        inputArray.insertElement(appCssIndex + 1, `'${value}'`);
      } else {
        inputArray.addElement(`'${value}'`);
      }
    }

    return this;
  }

  /** Persist edits to disk. */
  async save(): Promise<ViteConfigEditor> {
    // Keep file tidy but do not aggressively reformat user code
    this.file.formatText({ indentSize: 2, convertTabsToSpaces: true });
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
    if (!exported) throw new Error('No default export found in config file.');

    if (Node.isCallExpression(exported)) {
      const callee = exported.getExpression().getText();
      if (callee === 'defineConfig') {
        const [arg] = exported.getArguments();
        if (arg && Node.isObjectLiteralExpression(arg)) return arg;
      }
    } else if (Node.isObjectLiteralExpression(exported)) {
      return exported;
    }

    throw new Error(
      'Unsupported export shape. Expected `export default defineConfig({...})` or `export default {...}`.'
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
            Node.isIdentifier(p.getNameNode()) &&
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

    if (!propDecl) throw new Error('ensureObjectProperty: empty path');
    return propDecl;
  }
}

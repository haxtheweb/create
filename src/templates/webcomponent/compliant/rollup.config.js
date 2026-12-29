import nodeResolve from '@rollup/plugin-node-resolve';
import babel from '@rollup/plugin-babel';
import { rollupPluginHTML as html } from '@web/rollup-plugin-html';
import { importMetaAssets } from '@web/rollup-plugin-import-meta-assets';
import esbuild from 'rollup-plugin-esbuild';
import { cpSync, existsSync } from 'node:fs';

/**
 * DDD loads a font's stylesheet from a fonts/ folder beside the bundle, so
 * the build copies that folder in whole: each font keeps its font files and
 * its LICENSE next to its stylesheet.
 */
function copyDDDFonts() {
  return {
    name: 'copy-ddd-fonts',
    writeBundle(options) {
      const fonts = 'node_modules/@haxtheweb/d-d-d/lib/fonts';
      if (existsSync(fonts)) {
        cpSync(fonts, `${options.dir}/fonts`, { recursive: true });
      }
    },
  };
}

export default {
  input: 'index.html',
  output: {
    entryFileNames: '[hash].js',
    chunkFileNames: '[hash].js',
    assetFileNames: '[hash][extname]',
    format: 'es',
    dir: 'public',
  },
  preserveEntrySignatures: false,

  plugins: [
    /** Enable using HTML as rollup entrypoint */
    html({
      minify: true,
    }),
    /** Resolve bare module imports */
    nodeResolve(),
    /** Minify JS, compile JS to a lower language target */
    esbuild({
      minify: true,
      target: ['chrome126', 'edge126', 'firefox128', 'safari17.5'],
    }),
    /** Bundle assets references via import.meta.url */
    importMetaAssets({
      // DDD picks a font's stylesheet by name at runtime (a URL built from
      // a variable). This plugin cannot follow that at build time and stops
      // the build, so leave that one file as written; copyDDDFonts below
      // puts the fonts where that URL points.
      exclude: ['**/@haxtheweb/d-d-d/lib/fonts.js'],
    }),
    copyDDDFonts(),
    /** Minify html and css tagged template literals */
    babel({
      plugins: [
        [
          'babel-plugin-template-html-minifier',
          {
            modules: { lit: ['html', { name: 'css', encapsulation: 'style' }] },
            failOnError: false,
            strictCSS: true,
            htmlMinifier: {
              collapseWhitespace: true,
              conservativeCollapse: true,
              removeComments: true,
              caseSensitive: true,
              minifyCSS: true,
            },
          },
        ],
      ],
    }),
  ],
};

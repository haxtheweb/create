module.exports = {
  plugins: ["babel-plugin-transform-dynamic-import"],
  // the SSR workers and their shared module are plain ESM: babel would rewrite
  // import() into require(), which cannot load ESM-only packages (still copied)
  ignore: ["./src/templates/**/*", "./src/lib/programs/*.mjs"],
  presets: [
    [
      "@babel/env",
      {
        targets: {
          node: "18",
        },
        corejs: 2,
        useBuiltIns: "usage",
      },
    ],
  ],
};

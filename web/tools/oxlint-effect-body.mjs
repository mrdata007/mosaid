// An effect returns nothing or its cleanup. Written on one line without braces, it returns whatever its call answers: React then
// calls that value when the component goes away (a Promise there breaks the page). So: braces, or a cleanup function.
const EFFECTS = new Set(['useEffect', 'useLayoutEffect', 'useInsertionEffect']);
const BODIES = new Set(['BlockStatement', 'ArrowFunctionExpression', 'FunctionExpression']);

export default {
  meta: { name: 'mosaid' },
  rules: {
    'effect-body': {
      create: (context) => ({
        CallExpression(node) {
          const { callee } = node;
          const name = callee.type === 'MemberExpression' ? callee.property.name : callee.name;
          const effect = node.arguments[0];
          if (!EFFECTS.has(name) || effect?.type !== 'ArrowFunctionExpression' || BODIES.has(effect.body.type)) return;
          context.report({ node: effect.body, message: 'Put braces around the body of this effect: without them it returns the value of the call, and React runs that value as the cleanup.' });
        },
      }),
    },
  },
};

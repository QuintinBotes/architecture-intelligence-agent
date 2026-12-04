import { base } from '../../shared-deps';

export default {
  name: 'cart',
  exposes: { './Cart': './src/Cart' },
  shared: { ...base, react: { import: false } },
};

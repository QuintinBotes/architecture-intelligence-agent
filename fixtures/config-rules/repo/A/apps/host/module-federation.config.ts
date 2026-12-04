export default {
  name: 'host',
  remotes: { cart: 'cart@https://cart.x.test/remoteEntry.js' },
  shared: {
    react: { singleton: true, eager: true },
    'react-dom': { singleton: true },
  },
};

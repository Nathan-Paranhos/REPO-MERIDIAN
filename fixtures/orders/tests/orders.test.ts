import { createOrder } from '../src/orders.js';

test('atribui um identificador ao pedido', () => {
  expect(createOrder({ item: 'Café' }).id).toBeGreaterThan(0);
});

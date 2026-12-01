import { all, insert } from './store.js';

export function createOrder(input: { item: string }) {
  if (input.item.trim() === '') {
    throw new Error('O pedido precisa de um item.');
  }
  return insert(input.item);
}

export function listOrders() {
  return all();
}

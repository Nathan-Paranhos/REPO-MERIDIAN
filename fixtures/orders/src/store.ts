const orders: { id: number; item: string }[] = [];

export function insert(item: string) {
  const order = { id: orders.length + 1, item };
  orders.push(order);
  return order;
}

export function all() {
  return [...orders];
}

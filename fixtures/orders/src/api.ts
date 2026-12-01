import express from 'express';
import { createOrder, listOrders } from './orders.js';

const app = express();

app.post('/orders', (request, response) => {
  const order = createOrder(request.body);
  return response.status(202).json(order);
});

app.get('/orders', (_request, response) => {
  return response.status(200).json(listOrders());
});

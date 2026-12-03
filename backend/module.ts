import { module } from '@prisma/composer';
import backendService from './service.js';

export default module('swepack', ({ provision }) => {
  provision(backendService);
});

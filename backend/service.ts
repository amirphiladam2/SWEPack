
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import node from '@prisma/composer/node';
import { compute } from '@prisma/composer-prisma-cloud';

const servicePath = typeof __filename !== 'undefined' ? __filename : resolve('service.ts');

export default compute({
  name: 'backend',
  deps: {},
  build: node({
    module: pathToFileURL(servicePath).href,
    dir: 'dist',
    entry: 'src/server.js',
    dependencies: 'external',
  }),
});

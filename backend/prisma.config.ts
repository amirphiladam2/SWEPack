import "dotenv/config";
import { definePrismaConfig } from "@prisma/cli-engine";
import { defineConfig as ormConfig, prisma7Schema } from "@prisma/orm-postgres/config";
import { nodeBuild } from "@prisma/composer/node/control";
import {
  prismaCloud,
  prismaState,
} from "@prisma/composer-prisma-cloud/control";

export default definePrismaConfig({
  orm: ormConfig({
    contract: prisma7Schema("prisma/schema.prisma"),
    output: "src/prisma",
  }),
  composer: {
    entry: "./module.ts",
    extensions: [
      prismaCloud({
        region: "eu-central-1",
        ...(process.env.PRISMA_WORKSPACE_ID
          ? { workspaceId: process.env.PRISMA_WORKSPACE_ID }
          : {}),
      }),
      nodeBuild(),
    ],
    state: prismaState(),
  },
});

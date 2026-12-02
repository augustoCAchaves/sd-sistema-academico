// O @prisma/client declara o CLI `prisma` e o `typescript` como peers opcionais.
// Como os dois são devDependencies dos serviços, o pnpm os ligaria ao client e
// eles iriam parar na imagem de produção (~150 MB). Com o gerador `prisma-client`
// do Prisma 7 o client roda sem eles; o CLI só é usado no build e nas migrations.
module.exports = {
  hooks: {
    readPackage(pkg) {
      if (pkg.name === '@prisma/client') {
        for (const peer of ['prisma', 'typescript']) {
          delete pkg.peerDependencies?.[peer];
          delete pkg.peerDependenciesMeta?.[peer];
        }
      }
      return pkg;
    },
  },
};

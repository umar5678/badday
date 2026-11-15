// The shop with every defect turned on. Each badday check must fail against it.
import { DEFECTS, startShop, type Dialect } from '../shop/server.ts'

export const startBrokenShop = (port = 0, dialect: Dialect = 'flat') => startShop(DEFECTS, port, dialect)

// The shop with no defect. Each badday check must pass against it.
import { startShop, type Dialect } from '../shop/server.ts'

export const startFixedShop = (port = 0, dialect: Dialect = 'flat') => startShop([], port, dialect)

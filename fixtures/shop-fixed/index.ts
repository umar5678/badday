// The shop with no defect. Each badday check must pass against it.
import { startShop } from '../shop/server.ts'

export const startFixedShop = (port = 0) => startShop([], port)

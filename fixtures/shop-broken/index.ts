// The shop with every defect turned on. Each badday check must fail against it.
import { DEFECTS, startShop } from '../shop/server.ts'

export const startBrokenShop = (port = 0) => startShop(DEFECTS, port)

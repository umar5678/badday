// Starts the shop as its own process and prints its address. PORT picks the port, SHOP_DIALECT the dialect.
import { startBrokenShop } from './index.ts'

const shop = await startBrokenShop(Number(process.env.PORT ?? 0), process.env.SHOP_DIALECT === 'wrapped' ? 'wrapped' : 'flat')
console.log(shop.url)

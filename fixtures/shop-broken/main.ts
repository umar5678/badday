// Starts the shop as its own process and prints its address. PORT picks the port.
import { startBrokenShop } from './index.ts'

const shop = await startBrokenShop(Number(process.env.PORT ?? 0))
console.log(shop.url)

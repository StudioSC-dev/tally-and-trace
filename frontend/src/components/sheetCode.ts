import { pageCode } from '../store/pageCode'

/** What a sheet needs once it is there. `main.tsx` asks for the file after the page, and `Dialog` if it hasn't come. */
export const sheetCode = pageCode(() => import('./sheet'))

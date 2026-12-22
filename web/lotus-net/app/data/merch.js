import teeImage from '~/assets/merch/tee.webp'
import capImage from '~/assets/merch/cap.webp'
import mugImage from '~/assets/merch/mug.webp'
import stickerImage from '~/assets/merch/sticker.webp'

export const merch = [
  {
    id: 'tee',
    name: 'Lotus tee',
    image: teeImage,
    alt: 'Ivory crew neck with plum lettering and the Lotus mark',
    description: 'A heavyweight cotton tee printed with “Money is what we make it.”',
    usd: '$28 USD',
  },
  {
    id: 'cap',
    name: 'Lotus cap',
    image: capImage,
    alt: 'Plum cap with ivory lettering and the Lotus mark above the curved brim',
    description: 'An adjustable cotton cap embroidered with “We decide what counts.”',
    usd: '$24 USD',
  },
  {
    id: 'mug',
    name: 'Lotus mug',
    image: mugImage,
    alt: 'White ceramic mug with plum lettering and the Lotus mark',
    description: 'An 11 oz ceramic mug printed with “Money is what we make it.”',
    usd: '$16 USD',
  },
  {
    id: 'sticker',
    name: 'Lotus sticker',
    image: stickerImage,
    alt: 'Round ivory and plum sticker with the Lotus mark on a square backing sheet',
    description: 'A round vinyl sticker printed with “We decide what counts.”',
    usd: '$5 USD',
  },
]

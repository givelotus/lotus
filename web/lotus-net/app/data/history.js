export const moneyHistory = [
  {
    id: 'grain-account', date: '3100–2900 BC', title: 'A scribe keeps score in clay',
    text: 'A tablet from southern Mesopotamia records malt and barley. It likely tracked what a temple handed out. A mark could stand for grain that had already changed hands.',
    sources: [['The Met’s tablet and photograph', 'https://www.metmuseum.org/art/collection/search/327385']],
    art: { kind: 'artifact', image: 'grain-account', alt: 'Clay tablet with rows of incised accounting signs', caption: 'Grain account · Metropolitan Museum of Art, public domain' },
  },
  {
    id: 'return-to-mother', date: 'Around 2400 BC', title: 'Cancel the debt. Let the family go home.',
    text: 'Enmetena of Lagash left an inscription that describes canceling obligations and returning children and mothers to one another. The Sumerian term ama-gi₄, used for release or remission, is conventionally glossed “return to mother.” In a world where debt could bind a person to service, erasing what was owed could mean going home.',
    sources: [['Enmetena’s inscription', 'https://cdli.earth/artifacts/222593'], ['The inscription and the meaning of ama-gi₄', 'https://www.divlaw.uzh.ch/dam/jcr%3Afdbda831-078c-450f-b850-066c1e864b42/Johnson%2C%2520Lawgiving%2C%2520Manuscript%2520Version.pdf']],
    art: { kind: 'redemption-run', steps: ['Debt binds a person to service', 'Enmetena cancels the obligation', 'Families go home'] },
  },
  {
    id: 'lydian-coins', date: 'Late 600s BC', title: 'Lydia puts a lion on money',
    text: 'Some of the earliest coins were struck in western Anatolia. Lydian issuers stamped pieces of electrum, a mix of gold and silver. A lion’s head gave people a mark they could recognize as the piece passed from hand to hand.',
    sources: [['British Museum money gallery', 'https://www.britishmuseum.org/sites/default/files/2021-05/Money_Gallery_LPG_2020_Room_68.pdf'], ['The Met on Sardis and Lydian coinage', 'https://www.metmuseum.org/fr/essays/sardis'], ['Coin photograph and license', 'https://commons.wikimedia.org/wiki/File:Electrum_trite,_Alyattes,_Lydia,_620-563_BC.jpg'], ['CC BY-SA 3.0', 'https://creativecommons.org/licenses/by-sa/3.0/']],
    art: { kind: 'artifact', image: 'lydia-electrum', alt: 'Both sides of a Lydian electrum coin, with a lion’s head on one side', caption: 'Lydian electrum trite · Classical Numismatic Group, CC BY-SA 3.0' },
  },
  {
    id: 'debts-and-sins', date: 'Hebrew Bible and New Testament', title: 'What does it mean to forgive a debt?',
    text: 'In Leviticus, Jubilee means proclaiming liberty and returning to family and property. Deuteronomy calls for releasing debts. Later, Matthew’s Lord’s Prayer asks for forgiveness of debts. Luke asks for forgiveness of sins while promising to forgive people in debt to us. What people owed each other became a way to speak about what they owed God.',
    sources: [['Leviticus 25', 'https://bible.usccb.org/bible/leviticus/25'], ['Deuteronomy 15', 'https://bible.usccb.org/bible/deuteronomy/15'], ['Matthew 6', 'https://bible.usccb.org/bible/matthew/6'], ['Luke 11', 'https://bible.usccb.org/bible/luke/11']],
    art: { kind: 'motif', motif: 'record', mark: 'Forgive us our debts' },
  },
  {
    id: 'roman-debasement', date: 'AD 215', title: 'Caracalla puts two denarii on one coin',
    text: 'Caracalla introduced the antoninianus. It was valued at two denarii but contained only about one and a half denarii’s worth of silver. The new coin’s face value and silver content told two different stories about what it was worth.',
    sources: [['American Numismatic Society on Roman coinage', 'https://numismatics.org/rome-a-thousand-years-of-monetary-history/'], ['Manchester Museum on the antoninianus', 'https://money-in-a-time-of-crisis.museum.manchester.ac.uk/']],
    art: { kind: 'exchange', labels: ['Two denarii', 'Face value', 'One coin'], caption: 'The new coin contained about one and a half denarii’s worth of silver.' },
  },
  {
    id: 'gallienus-coinage', date: 'AD 260–268', title: 'A Roman silver coin turns mostly copper',
    text: 'Later emperors cut the silver content further. A coin of Gallienus from the 260s shows where that led. These coins were mostly copper, sometimes with a silver finish. Prices also rose in an empire under pressure from war and political upheaval. A familiar face on a coin could outlast its old metal content and its old buying power.',
    sources: [['Manchester Museum on coinage and rising prices', 'https://money-in-a-time-of-crisis.museum.manchester.ac.uk/'], ['Ghent University coin photograph and license', 'https://commons.wikimedia.org/wiki/File:Antoninianus,_Rome,_Gallienus_(alleen),_Romeins_keizerrijk_260-268_barcode_800000086952.jpg']],
    art: { kind: 'artifact', image: 'rome-gallienus', alt: 'A copper coin showing the emperor Gallienus in a spiked crown', caption: 'Coin of Gallienus · Ghent University, CC0' },
  },
  {
    id: 'diocletian-price-edict', label: 'Roman inflation and price edict', date: 'Late AD 301', title: 'Rome caps shoe prices. Will anyone still sell?',
    text: 'Diocletian and his co-rulers capped prices and wages. An inscription found in Athens lists a hundred denarii for soldiers’ shoes without nails. Lactantius, a critic of Diocletian, wrote that sellers grew afraid to offer goods and shortages worsened. Ludwig von Mises later explained how a binding price ceiling can cut supply. If the legal price makes it unprofitable to buy leather, pay workers and get shoes to market, some makers cut back or switch to other goods. More people want shoes at the lower price while fewer pairs reach the market.',
    sources: [['The surviving Athenian inscription, with translation', 'https://atticinscriptions.com/inscription/IGII25/13248'], ['Lactantius’s account in chapter VII', 'https://en.wikisource.org/wiki/Ante-Nicene_Fathers/Volume_VII/Lactantius/Of_the_Manner_in_Which_the_Persecutors_Died/Chap._VII'], ['Mises on how producers respond to price ceilings in Human Action', 'https://mises.org/online-book/human-action/chapter-xxx-interference-structure-prices/2-markets-reaction-government-interference']],
    related: [['See how Rome’s silver coin changed', 'gallienus-coinage']],
    art: { kind: 'paper', labels: ['Roman price edict', 'Soldiers’ shoes: at most 100 denarii'], caption: 'The surviving list sets a maximum price for soldiers’ shoes without nails.' },
  },
  {
    id: 'song-paper', date: 'Late AD 900s to early 1000s', title: 'Sichuan merchants trade heavy iron for paper',
    text: 'Iron coins weighed a lot. Merchants in Sichuan issued paper jiaozi redeemable in iron coin. People could pass a note around town instead of hauling the metal. When some issuers could no longer pay, holders discovered how much the convenience depended on the merchant behind the note.',
    sources: [['Richard von Glahn on private jiaozi and issuer insolvency', 'https://www.cambridge.org/core/books/abs/rise-and-demise-of-paper-money-in-imperial-china/northern-song-monetary-policy-and-the-invention-of-paper-currency-in-sichuan/8D4E47993802972BFFEE47EC0DF7CD22'], ['The coin redemption terms', 'https://onlinelibrary.wiley.com/doi/10.1111/ehr.13305']],
    related: [['Who can redeem a stablecoin today?', 'stablecoin-law']],
    art: { kind: 'exchange', labels: ['Paper jiaozi', 'Redeem for', 'Iron coin'], caption: 'The paper was a claim on the merchant’s coins.' },
  },
  {
    id: 'song-state-issuance', date: 'AD 1023–1024', title: 'The Northern Song takes over the printing',
    text: 'Regulation did little to restore confidence after private issuers failed. The Song established an office for the notes in 1023 and issued its own in 1024. It generally issued batches with a three-year circulation period and exchanged expired notes for new ones. The renewal date now depended on a public issuer and its rules.',
    sources: [['Journal of Financial Research dates the Jiaozi office', 'https://www.jryj.org.cn/CN/abstract/abstract1233.shtml'], ['Von Glahn dates the first government issuance', 'https://www.cambridge.org/core/books/abs/rise-and-demise-of-paper-money-in-imperial-china/northern-song-monetary-policy-and-the-invention-of-paper-currency-in-sichuan/8D4E47993802972BFFEE47EC0DF7CD22'], ['Guan and colleagues on the issue cycle', 'https://onlinelibrary.wiley.com/doi/10.1111/ehr.13305'], ['National Museum of China on the office and first official issue', 'https://en.chnmuseum.cn/Portals/0/web/exhibition/exhibitions/161120Chines-Epic/en.html'], ['Oxford’s cabinet on early paper money', 'https://www.cabinet.ox.ac.uk/printing-and-state-first-paper-money'], ['Reproduction and license', 'https://commons.wikimedia.org/wiki/File:Jiao_zi.jpg']],
    art: { kind: 'artifact', image: 'song-paper', alt: 'The print shows Chinese characters above people carrying goods', caption: 'A print associated with Song paper money · public domain' },
  },
  {
    id: 'geniza-hawala-flax', label: 'Medieval hawala in the Cairo Geniza', date: 'May–June AD 1038', title: 'A flax trader sends instructions to collect what he is owed',
    text: 'Yosef ibn Awkal kept track of bales of flax, shipping charges and warehouse fees. In the account that survives in the Cairo Geniza, he assigned collections to other people using hawala, a way to transfer who could collect a debt or who had to pay it. An associate could collect from the person named in the record. The trader could settle an account at a distance without carrying the coins himself.',
    sources: [['The flax account, with image and Marina Rustow’s translation', 'https://geniza.princeton.edu/en/documents/1272/']],
    related: [['See how two brokers pay a family in local cash', 'hawala-across-borders']],
    art: { kind: 'exchange', labels: ['Flax trader', 'Assigns collection', 'Associate'], caption: 'The account tells an associate who owes what and who can collect it.' },
  },
  {
    id: 'song-unbacked-notes', date: 'AD 1070s', title: 'The Song issues paper without matching coin',
    text: 'As spending on the northern frontier grew, the Song put out more jiaozi without taking in a matching amount of coin. Larger issues paid for grain purchases and recruitment. As the notes lost value, people who had already accepted them carried the loss into their next purchase.',
    sources: [['History of Song, chapter 181, on the issues and frontier spending', 'https://deltoi.com/zh/twenty-four-histories/songshi/chapter-181'], ['Research on coin received and notes issued from 1073', 'https://epress.lib.uts.edu.au/journals/index.php/provincial_china/article/download/2844/pdf'], ['Journal of Financial Research on fiscal over-issuance', 'https://www.jryj.org.cn/CN/abstract/abstract1233.shtml']],
    related: [['How much fiat did Tether hold against its tokens?', 'cftc-tether-order']],
    art: { kind: 'paper', labels: ['Song frontier spending', 'New notes, no matching coin'], caption: 'The government could spend newly issued notes. Holders faced a weaker exchange value.' },
  },
  {
    id: 'song-competing-notes', date: 'AD 1105', title: 'Another Song note enters circulation',
    text: 'The Song added the qianyin while jiaozi still circulated. The new note was tied to copper and iron coins and to goods the government controlled, including salt. Its use spread beyond Sichuan. A merchant now had to know which paper a customer offered and what they could exchange it for.',
    sources: [['The Economic History Review on qianyin and its backing', 'https://onlinelibrary.wiley.com/doi/10.1111/ehr.13305']],
    art: { kind: 'exchange', labels: ['Jiaozi', 'Circulate alongside', 'Qianyin'], caption: 'Two notes could circulate with different exchange rules.' },
  },
  {
    id: 'templars-pay-in-paris', date: 'AD 1206', title: 'The Templars pay a ransom in Paris',
    text: 'An English knight was held prisoner by Philip Augustus. At King John’s request, the Templars paid 500 marks of silver in Paris to secure his release. The English treasury was to reimburse the order in London. Money was already available where it was needed, and the debt could be settled in another city.',
    sources: [['Léopold Delisle’s study of Templar financial records', 'https://www.persee.fr/doc/crai_0065-0536_1887_num_31_3_69362?pageId=T1_333'], ['Inner Temple on Templar banking and deposits', 'https://publications.innertemple.org.uk/yearbook/articles/%2525yearbook%2525/the-knights-templars-the-first-city-bankers/']],
    related: [['Three Templars borrow against the king’s promise', 'templars-letter-of-credit'], ['How hawala brokers settle across borders', 'hawala-across-borders']],
    art: { kind: 'exchange', labels: ['Paris pays', 'Owed in', 'London'], caption: 'The Templars advanced the ransom in Paris. The English treasury owed them in London.' },
  },
  {
    id: 'templars-letter-of-credit', date: 'AD 1225', title: 'Three Templars carry the king’s promise to pay',
    text: 'A letter of credit let three English Templars on royal business borrow up to 25 marks. A lender who advanced the money could claim repayment from Henry III. The king also put his smaller treasury, called the wardrobe, at London’s New Temple that year. The order could hold cash, make payments on the king’s instructions and work with its houses abroad.',
    sources: [['Ignacio de la Torre on the letter of credit and the London treasury', 'https://www.ignaciodelatorre.com/web/data/articulo%20ashgate.pdf']],
    related: [['See the Paris ransom and London repayment', 'templars-pay-in-paris']],
    art: { kind: 'exchange', labels: ['Lender advances', 'Up to 25 marks', 'King repays'], caption: 'A letter backed by the king let the envoys borrow where they needed the money.' },
  },
  {
    id: 'yuan-paper-standard', date: 'AD 1260', title: 'Kublai Khan puts paper on a silver standard',
    text: 'The new Mongol ruler issued zhongtongchao, paper money pegged to silver that displaced earlier notes. Its reach grew with his territory. In the early years the silver constraint helped hold issuance and the price of the note in check.',
    sources: [['Guan and colleagues on the new note and silver standard', 'https://onlinelibrary.wiley.com/doi/10.1111/ehr.13305']],
    art: { kind: 'exchange', labels: ['Zhongtongchao', 'Pegged to', 'Silver'], caption: 'The Yuan paper standard began with a silver anchor.' },
  },
  {
    id: 'yuan-paper-inflation', date: 'AD 1352–1355', title: 'Late Yuan printing accelerates',
    text: 'By the 1350s the Yuan government was issuing vastly more paper, and holders lost purchasing power. Researchers who reconstructed prices and issuance found that warfare was associated with more printing, particularly after the silver constraint was gone. The loss for a shopkeeper showed up in what the same note bought.',
    sources: [['The reconstruction of Yuan issuance, inflation and military spending', 'https://onlinelibrary.wiley.com/doi/10.1111/ehr.13305']],
    related: [['What did people do when the notes lost value?', 'yuan-paper-rejected'], ['Who checks new coin issuance in Lotus?', 'money-that-serves-people']],
    art: { kind: 'paper', labels: ['Yuan currency reform', 'More notes, less buying power'], caption: 'The late Yuan issue was called zhizhengchao.' },
  },
  {
    id: 'yuan-paper-rejected', label: 'Yuan inflation and barter', date: 'AD 1356–1368', title: 'People stop taking Yuan paper money',
    text: 'As civil war strained Yuan finances, the notes people had used for wages, taxes and purchases lost much of their value. People began rejecting them after 1356. By the time the Yuan lost its rule in China in 1368, historical accounts describe widespread barter. The government had financed spending with notes. People still had to find terms they would accept from one another.',
    sources: [['Guan and colleagues on the rejection of Yuan notes and the return of barter', 'https://onlinelibrary.wiley.com/doi/full/10.1111/ehr.13305']],
    related: [['What drove the last Yuan paper issue?', 'yuan-paper-inflation']],
    art: { kind: 'exchange', labels: ['Yuan notes', 'Lose acceptance', 'Goods for goods'], caption: 'Direct exchange took the place of paper in many transactions.' },
  },
  {
    id: 'medici-bills-of-exchange', date: 'AD 1397', title: 'The Medici build a bank across borders',
    text: 'Giovanni di Bicci de’ Medici established the family bank in Florence. Its branches stretched across Europe and handled money for merchants and the Church. A bill of exchange could instruct a banker in another city to pay a named person in local money at an agreed rate. The family’s power grew from handling those payments, deposits and loans.',
    sources: [['Raymond de Roover’s history of the Medici Bank', 'https://www.fulcrum.org/concern/monographs/gh93gz54c'], ['De Roover on the bank’s exchange business', 'https://www.cambridge.org/core/journals/journal-of-economic-history/article/abs/medici-bank-financial-and-commercial-operations/E8865702110452B1C5B0341407C0DBAC']],
    art: { kind: 'exchange', labels: ['Florence', 'Bill directs', 'Pay abroad'], caption: 'A written order told a banker in another city whom to pay.' },
  },
  {
    id: 'naples-deposit-receipts', date: 'Late AD 1500s', title: 'In Naples, a deposit receipt becomes a payment',
    text: 'A customer who deposited coins at a Neapolitan bank could ask for a receipt called a fede di credito. The customer could sign it over to someone else and even write down a condition for payment. The coins could stay at the bank while the claim on them changed hands.',
    sources: [['Banco di Napoli archive on the fede di credito', 'https://www.fondazionebanconapoli.it/archivio/fede-di-credito/'], ['The surviving bank records', 'https://www.fondazionebanconapoli.it/archivio/guida-ai-fondi-degli-antichi-banchi-pubblici-napoletani/']],
    related: [['How Tether moved dollar balances between exchanges', 'tether-on-omni']],
    art: { kind: 'exchange', labels: ['Coins in bank', 'Sign over', 'Paper claim'], caption: 'The signed receipt passed to another person. The deposit stayed at the bank.' },
  },
  {
    id: 'venetian-bank-money', date: 'AD 1629–1631', title: 'Venice pays bills with money its bank creates',
    text: 'Famine and plague put Venice under pressure. The republic paid bills by adding spendable balances at the Banco del Giro. At the height of the plague the bank balances were worth about a quarter less in silver than before the crisis. These balances could still be transferred on the ledger. The exchange rate told holders how much coin their balance could buy.',
    sources: [['Financial History Review on the Giro’s accounts and the price shock', 'https://www.cambridge.org/core/journals/financial-history-review/article/pandemic-recession-and-helicopter-money-venice-16291631/57BC92A7134CD5076C1AA34BD865EBDF']],
    art: { kind: 'motif', motif: 'record', mark: 'Banco del Giro ledger' },
  },
  {
    id: 'stockholm-banknotes', date: 'AD 1661', title: 'A Swedish bank lends in paper',
    text: 'After Sweden introduced lighter copper coins, depositors asked for their heavier ones back. Johan Palmstruch’s bank began issuing credit notes as loans. A borrower could spend them, while a holder could claim coins from the bank. The bank could create a new loan and a new means of payment together.',
    sources: [['Sweden’s central bank on the first credit notes', 'https://www.riksbank.se/en-gb/about-the-riksbank/history/historical-timeline/1600-1699/first-banknotes-in-europe'], ['Bank of Canada study on note issuance and copper reserves', 'https://publications.gc.ca/collections/collection_2018/banque-bank-canada/FB3-5-2018-27-eng.pdf'], ['1666 note and license', 'https://commons.wikimedia.org/wiki/File:Sweden-Credityf-Zedels.jpg']],
    art: { kind: 'artifact', image: 'stockholm-note', alt: 'A 1666 Stockholms Banco note with signatures and seals', caption: 'Stockholms Banco credit note · public domain' },
  },
  {
    id: 'stockholm-bank-failure', date: 'AD 1667', title: 'Stockholms Banco runs out of coin',
    text: 'The bank issued more notes than it could pay out in coin. As people demanded redemption, it called in loans. The bank was liquidated in 1667. A note that had been easy to spend had become a claim on a failing bank. The Swedish parliament founded a successor bank the next year.',
    sources: [['Sweden’s central bank on the redemption run', 'https://www.riksbank.se/en-gb/about-the-riksbank/history/historical-timeline/1600-1699/first-banknotes-in-europe'], ['Deputy Governor Skingsley dates liquidation to 1667', 'https://www.riksbank.se/globalassets/media/tal/engelska/skingsley/2021/skingsley-building-payment-systems-for-our-grandchildren.pdf']],
    related: [['When exchange customers could no longer withdraw', 'mt-gox']],
    art: { kind: 'exchange', labels: ['Credit note', 'Redemption fails', 'Copper coin'], caption: 'A rush to redeem exposed the mismatch between notes and coins.' },
  },
  {
    id: 'banknote-promise', date: 'AD 1690s', title: 'The Bank of England writes a promise to pay',
    text: 'Some of the Bank of England’s first notes recorded a deposit and could circulate between people. The holder could claim payment from the bank. A merchant accepting the note took a bank’s promise in place of a bag of coin.',
    sources: [['The Bank of England’s early note', 'https://www.bankofengland.co.uk/museum/whats-on/exhibitions/325-years-exhibition/payments-through-time'], ['The Strand Magazine reproduction', 'https://commons.wikimedia.org/wiki/File:Bank_of_England_note_1699.jpg']],
    art: { kind: 'artifact', image: 'banknote-1699', alt: 'Bank of England note with printed text and handwriting', caption: '1699 note · The Strand Magazine, 1894, public domain' },
  },
  {
    id: 'ethiopian-salt-money', date: 'AD 1700s–1800s', title: 'In Ethiopia, a bar of salt buys things',
    text: 'By the 1800s, Ethiopian bars of rock salt called amole circulated alongside silver Maria Theresa thalers. A bar was useful in the kitchen and could pass through many hands as payment before anybody used it for cooking. In the meantime, sellers could take it because they knew other people would take it too.',
    sources: [['National Bank of Ethiopia on early currencies', 'https://nbe.gov.et/about-us/bank-notes/'], ['Richard Pankhurst on salt bars in trade', 'https://www.persee.fr/doc/jafr_0037-9166_1962_num_32_2_1358?pageId=T1_216'], ['Photograph and attribution', 'https://commons.wikimedia.org/wiki/File:Amole1.jpg'], ['CC BY 3.0', 'https://creativecommons.org/licenses/by/3.0/']],
    art: { kind: 'artifact', image: 'ethiopia-amole', alt: 'A rectangular bar of rock salt used as currency in Ethiopia', caption: 'Amole salt bar · Bertramz, CC BY 3.0. Resized.' },
  },
  {
    id: 'us-free-banking', label: 'U.S. free banking and wildcat notes', date: 'AD 1837–1860s', title: 'What’s a banknote worth two towns away?',
    text: 'Under free banking laws, banks that met state requirements could issue their own paper notes. They often deposited state bonds as backing. The holder could take a note to the issuing bank or its agent and ask for coin. Away from those counters, a merchant might take it for less than the printed amount. The discount depended on who issued the note and how hard it was to redeem. Some reckless issuers became known as wildcat banks. A remote location could make their notes harder to turn back into coin.',
    sources: [['Mark Carlson on backing, redemption and discounts', 'https://www.federalreserve.gov/econres/notes/feds-notes/a-brief-history-of-bank-notes-in-the-united-states-and-some-lessons-for-stablecoins-20260206.html'], ['Gerald Dwyer on wildcat banks and state laws', 'https://fraser.stlouisfed.org/files/docs/publications/frbatlreview/rev_frbatl_1996_v81no3.pdf#page=1']],
    related: [['See an earlier bank’s promise to pay', 'banknote-promise']],
    art: { kind: 'exchange', labels: ['Local banknote', 'Redeem at the bank', 'Gold or silver coin'], caption: 'A note could pass through several hands before anyone took it to the bank.' },
  },
  {
    id: 'stearns-company-scrip', label: 'Stearns coal-company scrip', date: 'Early AD 1900s', title: 'A coal miner borrows from the next payday',
    text: 'The Stearns coal company paid its miners in cash every two weeks. A worker who needed money sooner could take an advance in scrip, a coupon or token that the company store would accept. Stearns deducted the advance from the next paycheck. Some merchants outside the company accepted scrip too. Workers could face a discount when they traded it for cash.',
    sources: [['National Park Service on Stearns scrip and paydays', 'https://www.nps.gov/biso/learn/historyculture/scrip.htm']],
    related: [['See why merchants discounted distant banknotes', 'us-free-banking']],
    art: { kind: 'exchange', labels: ['Pay advance', 'Company scrip', 'Groceries and supplies'], caption: 'Scrip let workers buy between paydays. The company took the advance out of their pay.' },
  },
  {
    id: 'weimar-payday', label: 'Weimar hyperinflation', date: 'AD 1923', title: 'German workers rush to spend their pay',
    text: 'During Weimar hyperinflation, many employers paid wages daily. Workers hurried to buy goods because the same notes could buy less tomorrow. Some sellers demanded food or coal in exchange. Others closed. In November the government introduced the Rentenmark. By then, savings held in the old mark had lost almost all their value.',
    sources: [['Deutsche Bundesbank on daily wages, barter and the currency reform', 'https://www.bundesbank.de/en/tasks/topics/inflation-lessons-learnt-from-history-666006']],
    related: [['See how people stopped accepting Yuan notes', 'yuan-paper-rejected']],
    art: { kind: 'exchange', labels: ['Get paid', 'Spend today', 'Prices rise'], caption: 'Daily pay shortened the wait between earning money and buying what you needed.' },
  },
  {
    id: 'worgl-stamped-money', label: 'Wörgl stamped money and demurrage', date: 'AD 1932–1933', title: 'Wörgl puts a monthly cost on holding money',
    text: 'During the Depression, the Austrian town of Wörgl paid for public works with local notes and accepted them for town taxes. At the end of each month, the holder had to buy a stamp worth 1% of face value to keep the note current. This holding cost, called demurrage, was meant to keep the notes moving. The town carried out public works during the experiment, though it’s hard to tell how much the stamp rule itself contributed. In 1933, Austria’s administrative court upheld a ban on the notes.',
    sources: [['Alex von Muralt’s 1933 account of the monthly stamp', 'https://userpage.fu-berlin.de/~roehrigw/schmitt/text6.htm'], ['Austrian Administrative Court on the experiment and the ruling', 'https://www.vwgh.gv.at/150-Jahre-VwGH/202620.html']],
    related: [['See why Weimar workers hurried to spend', 'weimar-payday'], ['See how Lotus v1 burned fees when people sent payments', 'lotus']],
    art: { kind: 'paper', labels: ['Wörgl work certificate', 'Monthly stamp · 1% of face value'], caption: 'The person holding the note at month’s end paid for the stamp.' },
  },
  {
    id: 'us-deposit-insurance', date: 'January 1, AD 1934', title: 'Deposit insurance changes who takes the loss',
    text: 'After waves of bank failures, the United States opened its national deposit-insurance program. It initially covered up to $2,500 per depositor at insured banks. If a covered bank failed, insured depositors could recover their money through a fund financed by bank assessments. The protection depended on what kind of balance they held and where.',
    sources: [['The FDIC dates the first coverage and records its limit', 'https://www.fdic.gov/90years'], ['How the FDIC finances deposit insurance', 'https://www.fdic.gov/about/what-we-do']],
    related: [['What happened to customer balances at FTX?', 'ftx-collapse']],
    art: { kind: 'paper', labels: ['First federal coverage', 'Up to $2,500 per depositor'], caption: 'The initial limit applied at banks covered by the program.' },
  },
  {
    id: 'bretton-woods', date: 'July AD 1944', title: 'The Bretton Woods agreement puts the dollar at the center',
    text: 'Delegates from 44 countries agreed on the framework for a postwar currency system. Other countries would peg their currencies to the dollar, with room for adjustments. Foreign monetary authorities could convert dollars to U.S. gold at $35 an ounce. That last promise mattered when other countries accumulated dollars faster than the United States accumulated gold.',
    sources: [['Federal Reserve History on Bretton Woods', 'https://www.federalreservehistory.org/essays/bretton-woods-launched'], ['Conference photograph and public-domain status', 'https://commons.wikimedia.org/wiki/File:Coe_Bretton_Woods_1944.jpg']],
    art: { kind: 'artifact', image: 'bretton-woods', alt: 'Attendees gather after the opening ceremonies at Bretton Woods', caption: 'Bretton Woods opening ceremonies · National Archives, public domain' },
  },
  {
    id: 'gold-window', date: 'August 15, AD 1971', title: 'Nixon closes the gold window',
    text: 'With confidence in the U.S. gold commitment weakening, President Nixon suspended gold conversion for foreign monetary authorities. They still held dollars. What changed was what they could demand from the United States for those dollars. Attempts to preserve fixed exchange rates continued before major currencies floated in 1973.',
    sources: [['Nixon’s message to other governments', 'https://history.state.gov/historicaldocuments/frus1969-76v03/d169'], ['Federal Reserve History on the end of convertibility', 'https://www.federalreservehistory.org/essays/gold-convertibility-ends']],
    related: [['What did Tether hold against its tokens?', 'cftc-tether-order']],
    art: { kind: 'exchange', labels: ['Official dollars', 'Conversion suspended', 'U.S. gold'], caption: 'The $35-per-ounce official exchange ended.' },
  },
  {
    id: 'hawala-across-borders', date: 'December AD 2002', title: 'Hawala sends money home through two brokers',
    text: 'In its December 2002 issue, an IMF magazine described a practice older than the report. A worker pays a broker and sends a code home. The broker instructs a partner near the family to pay. The partner checks the code and hands over local cash. The two brokers settle what they owe each other later, sometimes by offsetting a transfer going the other way.',
    sources: [['The IMF’s December 2002 issue', 'https://www.imf.org/external/pubs/ft/fandd/2002/12/elqorchi.htm']],
    related: [['See a medieval hawala in the Cairo Geniza', 'geniza-hawala-flax'], ['The Templars paid in Paris and were owed in London', 'templars-pay-in-paris']],
    art: { kind: 'exchange', labels: ['Worker pays', 'Code travels', 'Family paid'], caption: 'The code helps identify the recipient. The brokers settle their balance separately.' },
  },
]

export const origins = [
  { date: '1982', title: 'Private digital cash', name: 'David Chaum', kind: 'Earlier experiment',
    illustration: ['blind-signature', 'A customer hides a coin’s identifier, gets the bank’s signature, and uncovers the signed coin.'],
    summary: 'Blind signatures let a bank issue digital cash without seeing which of its coins a customer later spent. DigiCash built on that idea.',
    source: 'https://chaum.com/wp-content/uploads/2022/01/Chaum-blind-signatures.pdf' },
  { date: 'January 1991', title: 'Linked timestamps', name: 'Stuart Haber and W. Scott Stornetta', kind: 'Cited in the whitepaper',
    illustration: ['linked-timestamps', 'Three timestamped records in sequence, each later record pointing back to its predecessor.'],
    summary: 'Link a document’s timestamp to earlier records, so changes to the sequence leave evidence.',
    source: 'https://nakamotoinstitute.org/library/time-stamp-digital-document/' },
  { date: 'January 11, 1996', title: 'The U.S. closes its PGP investigation', name: 'Phil Zimmermann', kind: 'Encryption export case',
    illustration: ['encrypted-mail', 'An email message is encrypted into ciphertext that a bystander cannot read.'],
    summary: 'Pretty Good Privacy let people encrypt their own email. U.S. authorities investigated after the software spread overseas. They closed the case without bringing charges.',
    source: 'https://philzimmermann.com/docs/pgpfone10b7.pdf' },
  { date: '1998', title: 'b-money', name: 'Wei Dai', kind: 'Cited in the whitepaper',
    illustration: ['shared-ledgers', 'Three participants’ ledgers each show a matching copy of the same two entries.'],
    summary: 'Imagine people keeping their own copies of the accounts and using computing work to create money.',
    source: 'https://www.weidai.com/bmoney.txt' },
  { date: 'August 1, 2002', title: 'Hashcash', name: 'Adam Back', kind: 'Used as a model',
    illustration: ['hash-puzzle', 'Three guesses are rejected, followed by a hash whose leading zeroes meet the puzzle’s target.'],
    summary: 'Make a puzzle costly to solve and cheap to check. Hashcash used that idea against spam. Bitcoin adapted it for mining.',
    source: 'https://www.hashcash.org/papers/hashcash.pdf' },
  { date: 'August 15, 2004', title: 'Reusable proof of work', name: 'Hal Finney', kind: 'Earlier experiment',
    illustration: ['proof-exchange', 'A server accepts an old token and issues a new one. The old token is crossed out.'],
    summary: 'Finney made proofs of work into tokens people could pass along. He proposed reusing them as postage for email. A server kept track of which tokens had been spent.',
    source: 'https://nakamotoinstitute.org/library/rpow/' },
  { date: 'December 2005', title: 'Bit Gold', name: 'Nick Szabo', kind: 'Acknowledged later',
    illustration: ['work-chain', 'Three proofs of work, each timestamped and linked to the next.'],
    summary: 'Szabo proposed chaining and timestamping proofs of work. Satoshi named Bit Gold as a predecessor in 2010.',
    source: 'https://unenumerated.blogspot.com/2005/12/bit-gold.html' },
]

export const junctions = {
  'ethereum-dao-fork': { type: 'Ledger split', from: 'Ethereum before the DAO fork', to: ['Ethereum (ETH)', 'Ethereum Classic (ETC)'] },
  'bitcoin-cash': { type: 'Ledger split', from: 'Bitcoin', to: ['Bitcoin (BTC)', 'Bitcoin Cash (BCH)'] },
  'segwit2x': { type: 'Planned split suspended', from: 'Bitcoin (BTC)', to: ['Bitcoin (BTC) continues', 'SegWit2x plan shelved'], tentative: true },
  'bitcoin-sv': { type: 'Ledger split', from: 'Bitcoin Cash', to: ['Bitcoin Cash (BCH)', 'Bitcoin SV (BSV)'] },
  'paying-for-maintenance': { type: 'Ledger split', from: 'Bitcoin Cash', to: ['Bitcoin Cash (BCH)', 'Bitcoin Cash ABC (BCHA)'] },
  lotus: { code: ['Bitcoin ABC source', 'Lotus v1 source'], genesis: 'Lotus v1 starts at its own block zero' },
  'lotus-v2': { code: ['Lotus Legacy and Bitcoin ABC source', 'Lotus source'], genesis: 'Lotus is designed to start at its own block zero' },
  ecash: { type: 'Rename · same ledger', from: 'Bitcoin Cash ABC (BCHA)', to: ['eCash (XEC)'] },
}

export const chapters = [
  {
    id: 'the-paper',
    label: 'The paper',
    title: 'Two people, no cashier',
    date: 'October 31, 2008',
    paragraphs: [
      'An email landed on the cryptography mailing list. Its author, Satoshi Nakamoto, proposed money two people could send directly. Anyone running the software could check the record and the rules for issuing new coins.',
      'When a mailing-list reader asked about scaling, Satoshi used Visa’s traffic to think through bandwidth and imagined lighter verification for users. That argument about capacity was there before the software launched.',
    ],
    quote: 'sent directly from one party to another without going through a financial institution',
    quoteCredit: 'Bitcoin whitepaper, abstract',
    sources: [
      ['Bitcoin whitepaper', 'https://bitcoin.org/bitcoin.pdf'],
      ['Whitepaper announcement, October 2008', 'https://satoshi.nakamotoinstitute.org/emails/cryptography/1/'],
      ['Satoshi on scaling, November 2008', 'https://satoshi.nakamotoinstitute.org/emails/cryptography/2/'],
    ],
  },
  {
    id: 'satoshi-napster',
    title: 'Satoshi explains why Bitcoin has no head to cut off',
    date: 'November 6, 2008',
    paragraphs: [
      'A reader of the cryptography mailing list argued that cryptography could not solve political problems. Satoshi pointed to Napster, which depended on a central service, and to Gnutella and Tor, which were harder to shut down. A way to exchange money directly could give people room to act even when they had little power over the rules.',
    ],
    sources: [['Satoshi’s original mailing-list reply', 'https://www.metzdowd.com/pipermail/cryptography/2008-November/014823.html']],
  },
  {
    id: 'bitcoin-genesis',
    label: 'Bitcoin’s first block',
    title: 'Satoshi puts a bank bailout headline in Bitcoin’s first block',
    date: 'January 3, 2009',
    quote: 'The Times 03/Jan/2009 Chancellor on brink of second bailout for banks',
    quoteCredit: 'Text in Bitcoin block 0',
    paragraphs: [
      'The Times reported that Britain’s chancellor, Alistair Darling, was considering more support for banks as lending dried up. Satoshi put that day’s print headline in the first block, leaving a public marker of when the ledger began. The software release followed five days later.',
    ],
    related: [['A mining pool echoes the headline in 2020', 'bitcoin-halving-headline-2020']],
    sources: [
      ['The original Times article, archived', 'https://web.archive.org/web/20090708112425/http://business.timesonline.co.uk/tol/business/industry_sectors/banking_and_finance/article5434660.ece'],
      ['Bitcoin block 0 and its embedded headline', 'https://blockstream.info/block/000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f'],
    ],
  },
  {
    id: 'bitcoin-first-release',
    label: 'Bitcoin v0.1',
    title: 'Satoshi publishes the software',
    date: 'January 8, 2009',
    paragraphs: [
      'Satoshi announced Bitcoin v0.1 on the cryptography mailing list. Readers could download the program, connect to peers and try generating coins. The release put the ideas about checking transactions and issuing coins into software other people could run.',
    ],
    sources: [['Bitcoin v0.1 announcement', 'https://satoshi.nakamotoinstitute.org/emails/cryptography/16/']],
  },
  {
    id: 'first-bitcoin-payment',
    label: 'The first payment',
    title: 'Satoshi sends Hal ten bitcoin',
    date: 'January 12, 2009',
    paragraphs: [
      'Hal Finney had been running Bitcoin and reporting bugs. Satoshi sent him ten bitcoin to see whether a payment between two people worked. Finney later wrote that it was the first transaction. The transfer is recorded in block 170.',
    ],
    sources: [
      ['Hal Finney’s first-hand account', 'https://bitcointalk.org/index.php?topic=155054.0'],
      ['Bitcoin block 170', 'https://www.blockchain.com/explorer/blocks/btc/170'],
    ],
  },
  {
    id: 'satoshi-on-trust',
    title: "Satoshi asks how much trust money should require",
    date: 'February 11, 2009',
    paragraphs: [
      "On the P2P Foundation forum, Satoshi asked why using money meant having to trust a central bank to preserve its value and a bank to hold it and protect your privacy. Bitcoin let people keep the keys themselves and use a shared record to check that a coin had been spent only once.",
      "The whitepaper showed how the software could work. The forum post said what Satoshi thought it was for.",
    ],
    sources: [
      ["Satoshi’s P2P Foundation post and replies", "https://satoshi.nakamotoinstitute.org/posts/p2pfoundation/threads/1/"],
    ],
  },
  {
    id: 'satoshi-investment-pitch',
    title: 'Satoshi asks Malmi to take the investment pitch off the site',
    date: 'June 11, 2009',
    paragraphs: [
      'Martti Malmi helped build Bitcoin’s early website. In an email about the wording, Satoshi asked him to delete a bullet point that encouraged visitors to treat bitcoin as an investment. Readers could reach their own conclusions. He also asked Malmi what he thought of a word someone had suggested for Bitcoin: cryptocurrency.',
    ],
    sources: [['Satoshi’s June 11 email, published by Martti Malmi', 'https://mmalmi.github.io/satoshi/#email-19']],
  },
  {
    id: 'bitcoin-pizza',
    label: 'The pizza trade',
    title: 'Laszlo Hanyecz pays 10,000 bitcoin for two pizzas',
    date: 'May 22, 2010',
    paragraphs: [
      'Laszlo Hanyecz wanted two pizzas delivered. He offered 10,000 bitcoin to anyone who would order them. Four days later he posted that dinner had arrived and thanked another forum user, jercos. Bitcoin could already get from one computer to another. Now it had got dinner to his door.',
    ],
    sources: [
      ['Hanyecz’s original offer and confirmation', 'https://bitcointalk.org/index.php?topic=137.0'],
    ],
  },
  {
    id: 'andresen-faucet',
    label: 'Gavin opens the faucet',
    title: 'Gavin Andresen gives strangers five bitcoin each',
    date: 'June 11, 2010',
    paragraphs: [
      'Solve a CAPTCHA. Paste an address. Press the button. Five bitcoin would appear in your wallet. Gavin Andresen put up his own coins and invited other people to refill the faucet. A newcomer could try the software before finding anybody willing to sell them a coin.',
    ],
    sources: [
      ['Andresen’s original faucet announcement', 'https://bitcointalk.org/index.php?topic=183.0'],
    ],
  },
  {
    id: 'satoshi-on-anonymity',
    title: 'Satoshi takes “anonymous” off the Bitcoin homepage',
    date: 'July 6, 2010',
    paragraphs: [
      'Satoshi told Martti Malmi that someone could dig through the public transaction history and identify people who thought their payments were private. Bitcoin addresses could be used as stand-ins for names. Once an address was linked to a person, the record of its payments was still there to read.',
    ],
    related: [['Stamp puts private messages and payments together', 'stamp']],
    sources: [['Satoshi’s July 6 email, published by Martti Malmi', 'https://mmalmi.github.io/satoshi/#email-197']],
  },
  {
    id: 'satoshi-snack-machine',
    title: "Can Bitcoin pay for a snack before you walk away?",
    date: 'July 17, 2010',
    paragraphs: [
      "A forum user named Insti asked when a vending machine should release a snack. A Bitcoin payment could show up in seconds, but the machine had to decide what to do before a miner confirmed it. Hanyecz suggested that a small purchase might be worth accepting right away. Satoshi discussed having a payment processor listen across the network for a competing spend.",
      "Seeing a payment and knowing it will stick are two different things. A candy bar made that distinction concrete.",
    ],
    sources: [
      ["The original snack machine discussion, with Satoshi’s replies", "https://satoshi.nakamotoinstitute.org/posts/bitcointalk/threads/114/"],
    ],
  },
  {
    id: 'bytemaster-vs-satoshi',
    title: "Bytemaster takes on Satoshi over checkout speed",
    date: 'July 28, 2010',
    paragraphs: [
      "Dan Larimer, posting as bytemaster, argued that ten minutes was too long to confirm a purchase. He proposed trusted “bit-banks” that could process small payments and settle balances with one another later. Satoshi pointed to the snack machine discussion as a way to handle small payments and ended the reply with his often-quoted refusal to spend more time convincing Larimer.",
      "Larimer later helped build BitShares, Steem and EOS. Those projects used a different approach to scale, giving a set of elected producers the job of making blocks.",
    ],
    related: [["The Bitcoin snack machine", "satoshi-snack-machine"], ["BitShares uses a ledger to run an exchange", "bitshares-launch"]],
    sources: [
      ["The BitcoinTalk exchange", "https://bitcointalk.org/index.php?topic=532.msg6306#msg6306"],
      ["Larimer’s projects and the archival record", "https://bitcoin-institute.pages.dev/participants/daniel-larimer/"],
    ],
  },
  {
    id: 'satoshi-on-mining-energy',
    title: 'Bitcoin’s first miners argue over the power bill',
    date: 'August 7, 2010',
    paragraphs: [
      'A forum reader questioned whether mining used more resources than Bitcoin was worth. Satoshi compared it to digging for gold. He expected the exchanges people could make with Bitcoin to be worth more than the electricity miners would use. It was an argument about what the system would do for people and what it would cost to run.',
    ],
    sources: [['The BitcoinTalk discussion and Satoshi’s replies', 'https://satoshi.nakamotoinstitute.org/posts/bitcointalk/threads/167/']],
  },
  {
    id: 'bitcoin-overflow',
    label: 'The 184 billion bitcoin bug',
    title: 'One block creates more than 184 billion bitcoin',
    date: 'August 15, 2010',
    paragraphs: [
      'Jeff Garzik spotted more than 184 billion bitcoin in a single transaction. A mistake in the way the software added the amounts let it accept the block. Satoshi released a fix that day. Miners followed the corrected rules and built a new block at the same height. The corrected chain overtook the one with the bad block.',
      'The supply limit was in the rules people ran. It held because people noticed the break, fixed the software and chose to run the fix.',
    ],
    sources: [
      ['Garzik’s original forum report', 'https://bitcointalk.org/index.php?topic=822.0'],
      ['Satoshi’s release of the fix', 'https://bitcointalk.org/index.php?topic=827.0'],
      ['Satoshi tracks the two branches', 'https://bitcointalk.org/index.php?topic=823.msg9648#msg9648'],
      ['The block at height 74,638 that Bitcoin kept', 'https://blockstream.info/block/000000000069e1affe7161ab4bcbeacebb4ddf155b50e807f42de971b688a09b'],
    ],
  },
  {
    id: 'satoshi-grey-metal',
    title: 'Satoshi imagines a grey metal you can send over a wire',
    date: 'August 27, 2010',
    paragraphs: [
      'In a discussion about Ludwig von Mises, Satoshi imagined a metal as scarce as gold with no use in jewelry or industry. It had one unusual property. You could send it over a communications channel.',
      'If someone would buy it at the other end, it could carry value across a distance. Satoshi wondered if people would want some because they could picture using it that way. A collector might give it the first price. The next buyer might want it because somebody else would take it in payment.',
    ],
    sources: [['Satoshi’s original BitcoinTalk reply', 'https://bitcointalk.org/index.php?topic=583.msg5984#msg5984']],
  },
  {
    id: "satoshi-block-size",
    title: "Satoshi shows how Bitcoin could raise the one-megabyte limit",
    date: "October 3–4, 2010",
    paragraphs: [
      "Jeff Garzik posted a patch to make room for more payments. Bitcoin already capped the data in each block at one megabyte. Running Garzik’s patch on your own could put you out of step with everyone else.",
      "Satoshi suggested shipping the new rule in advance and switching it on at an agreed block number, if Bitcoin got close to needing the room. The exchange already showed what made a capacity upgrade hard. The code could fit on a few lines. Getting people to change rules together was the work.",
    ],
    sources: [
      ["Garzik’s patch and Satoshi’s replies", "https://bitcointalk.org/index.php?topic=1347.0"],
    ],
  },
  {
    id: 'wikileaks-debate',
    label: 'Satoshi asks WikiLeaks to wait',
    title: 'Forum users pitch Bitcoin for WikiLeaks. Satoshi says wait.',
    date: 'December 5, 2010',
    paragraphs: [
      'When forum members talked about sending donations to WikiLeaks, Satoshi asked them to slow down. The money could move without the permission of a payment company. A small group of people still had to keep young software running under the attention that would bring.',
    ],
    sources: [
      ['The original forum thread', 'https://bitcointalk.org/index.php?topic=1735.0'],
      ['Satoshi’s December 5 reply', 'https://bitcoin-institute.pages.dev/entries/forum/bitcointalk/topic-1735/2010-12-05-re-wikileaks/'],
    ],
  },
  {
    id: 'bitcoin-android-wallet',
    label: 'An early Bitcoin wallet for Android',
    title: 'Bitcoin starts to fit in a pocket',
    date: 'March 11, 2011',
    paragraphs: [
      'Andreas Schildbach posted an experimental Android wallet. You could scan a QR code to pay. The app only used the test network. Android gave it four megabytes of working memory, too little to handle the live ledger with that version of the software. Hal Finney joined the thread to ask how the app might store the chain elsewhere.',
    ],
    sources: [['Schildbach’s announcement and Finney’s reply', 'https://bitcointalk.org/index.php?topic=4384.0']],
  },
  {
    id: 'namecoin-announcement',
    title: "Namecoin takes Bitcoin’s code and starts a ledger for names",
    date: 'April 18, 2011',
    paragraphs: [
      "Vincent Durham, posting as vinced, published Namecoin after a forum discussion about replacing parts of the domain name system. Namecoin used its own ledger to record who could register and update a name. The same machinery that kept two people from spending one coin could keep two people from registering one name.",
    ],
    sources: [
      ["Durham’s signed announcement on BitcoinTalk", "https://bitcointalk.org/index.php?topic=6017.msg88371"],
    ],
  },
  {
    id: 'the-handoff',
    label: 'Satoshi steps away',
    title: 'Satoshi hands the alert key to Gavin Andresen',
    date: 'April 23–26, 2011',
    paragraphs: [
      'Satoshi told Mike Hearn that Bitcoin was in good hands with Gavin Andresen and the other contributors. On April 26, Satoshi sent Gavin the key used to warn Bitcoin users about emergencies. In the same email, he asked Gavin to draw attention to the open-source project and give its developers more credit.',
      'Anyone could still download and change the source code. Far fewer people could put out the version most users would install. Bitcoin had taken the cashier out of a payment. The people who maintained it still had to trust one another.',
    ],
    sources: [
      ['Satoshi’s email to Mike Hearn', 'https://plan99.net/~mike/satoshi-emails/thread5.html'],
      ['Satoshi’s April 26 email, preserved by Gavin Andresen', 'https://bitcoin-institute.pages.dev/entries/threads/correspondence/gavin-andresen/'],
      ['The High Court’s chronology of Satoshi’s departure', 'https://www.judiciary.uk/wp-content/uploads/2024/05/COPA-v-Wright-Judgment.pdf'],
    ],
  },
  {
    id: 'gavin-cia-talk',
    label: 'Bitcoin at CIA headquarters',
    title: 'Gavin takes Bitcoin to Langley',
    date: 'June 14, 2011',
    paragraphs: [
      'Gavin Andresen told Satoshi about an invitation from In-Q-Tel in their known April 26 email exchange. The next day he told BitcoinTalk he had agreed to give a presentation about Bitcoin at CIA headquarters to an emerging-technologies conference.',
      'Satoshi had already told Mike Hearn he was moving on on April 23. No reply to Gavin’s April 26 email is known. Gavin gave the talk in June and later shared the slides on the forum.',
    ],
    sources: [
      ['Gavin’s April forum announcement', 'https://bitcointalk.org/index.php?topic=6652.0'],
      ['Gavin’s email to Satoshi, April 26', 'https://bitcoin-institute.pages.dev/entries/aftermath/2011-04-26-andresen-to-satoshi-cia-visit/'],
      ['Gavin’s June follow-up after the presentation', 'https://bitcointalk.org/index.php?topic=6652.480'],
      ['Satoshi’s April 23 reply to Hearn', 'https://plan99.net/~mike/satoshi-emails/thread5.html'],
    ],
  },
  {
    id: 'litecoin-launch',
    title: "Charlie Lee tries again with Litecoin",
    date: 'October 13, 2011',
    paragraphs: [
      "After helping launch Fairbrix, Charlie Lee adapted Bitcoin’s code for a new network with blocks roughly every two and a half minutes and a different mining algorithm. He gave forum readers the software before mining opened, so they could prepare to join at the same time.",
    ],
    related: [["Coinbase offers Litecoin to retail users", "coinbase-adds-litecoin"]],
    sources: [
      ["Lee’s original BitcoinTalk announcement", "https://bitcointalk.org/index.php?topic=47417.msg564478"],
      ["Lee on Fairbrix and how Litecoin launched", "https://unchainedcrypto.com/charlie-lee-on-how-litecoin-can-be-truly-successful/"],
      ["The Litecoin Foundation’s launch history", "https://litecoin.com/news/deep-dive-to-celebrate-litecoins-12th-birthday"],
    ],
  },
  {
    id: "satoshidice-launch",
    title: "SatoshiDICE turns a Bitcoin payment into a bet",
    date: "April 24, 2012",
    paragraphs: [
      "Erik Voorhees announced a game that took bets directly from a Bitcoin wallet. A player sent a payment to an address associated with certain odds. The game could send a payout back to the player’s wallet.",
      "A payment could do more than settle a bill. Here it was the instruction that made the game run. Every on-chain bet and payout also took space in the same blocks as everyone else’s transactions.",
    ],
    sources: [
      ["Voorhees’s original launch thread", "https://bitcointalk.org/index.php?topic=77870.0"],
      ["A 2013 analysis of the transaction graph before and after launch", "https://snap.stanford.edu/class/cs224w-2013/projects2013/cs224w-029-final.pdf"],
    ],
  },
  {
    id: 'bitcoin-foundation',
    label: 'The Bitcoin Foundation launches',
    title: 'Bitcoin gets a foundation and a way to pay its developers',
    date: 'September 27, 2012',
    paragraphs: [
      'Gavin Andresen announced the Bitcoin Foundation on the same forum where he had given away five bitcoin. He took the Linux Foundation as his model and planned to fund the work with member dues and donations. The first reply asked whether this was a move toward centralization.',
      'Andresen thanked Peter Vessenes, Patrick Murck, Jon Matonis and Roger Ver for helping get it started, along with BitInstant’s Charlie Shrem and Mt. Gox’s Mark Karpelès. Shrem and Karpelès held board seats. The Foundation could hire people and send witnesses to Washington. Anyone running Bitcoin still had to decide which software to run.',
    ],
    sources: [
      ['Gavin’s launch post and the forum response', 'https://bitcointalk.org/index.php?topic=113400.0'],
      ['A Foundation incorporation record listing the directors', 'https://find-and-update.company-information.service.gov.uk/company/08796802/filing-history/MzA4OTczOTY3OWFkaXF6a2N4/document'],
      ['The Foundation’s 2014 annual members meeting', 'https://blog.bitmex.com/wp-content/uploads/2019/09/Bitcoin2014_AnnualMembersMeetingTranscript.pdf'],
    ],
  },
  {
    id: 'first-halving',
    label: 'The first halving',
    title: 'Bitcoin cuts the reward for mining a block in half',
    date: 'November 28, 2012',
    paragraphs: [
      'At block 210,000, Bitcoin’s block subsidy dropped from 50 to 25 bitcoin. Miners still collected transaction fees. The schedule had been written into the software before Bitcoin had a market price.',
    ],
    sources: [
      ['Bitcoin block 210,000', 'https://www.blockchain.com/explorer/blocks/btc/210000'],
      ['Bitcoin Core’s subsidy rule', 'https://github.com/bitcoin/bitcoin/blob/v27.0/src/validation.cpp'],
    ],
  },
  {
    id: 'the-night-bitcoin-split',
    label: 'The accidental fork',
    title: 'One block, two versions of Bitcoin',
    date: 'March 11, 2013',
    paragraphs: [
      'Newer Bitcoin software accepted a block that some older nodes could not process. Suddenly two groups of computers disagreed about which payments counted.',
      'Developers and mining pools coordinated a return to the chain the older software could follow. Gavin sent an alert and later wrote the postmortem. Keeping a decentralized system running took a very human phone book.',
    ],
    sources: [
      ['Gavin Andresen’s fork postmortem, BIP 50', 'https://github.com/bitcoin/bips/blob/master/bip-0050.mediawiki'],
    ],
  },
  {
    id: 'fincen-guidance',
    label: 'FinCEN guidance',
    title: 'A payment and a business face different rules',
    date: 'March 18, 2013',
    paragraphs: [
      'The U.S. Treasury’s financial-crimes bureau distinguished people who use virtual currency from businesses that administer or exchange it. Using it to buy goods did not by itself make someone a money services business. Exchanges and transmitters could have registration and reporting duties.',
    ],
    sources: [
      ['FinCEN’s March 2013 guidance', 'https://www.fincen.gov/resources/statutes-regulations/guidance/application-fincens-regulations-persons-administering'],
    ],
  },
  {
    id: 'winklevoss-trust',
    label: 'The Winklevoss Bitcoin Trust',
    title: 'The Winklevoss twins pitch bitcoin for a brokerage account',
    date: 'July 1, 2013',
    paragraphs: [
      'Cameron and Tyler Winklevoss filed to sell shares in a trust that would hold bitcoin. Buying a share would let someone follow the price without learning how to hold or send a coin. The experiment had started with a payment from one computer to another. The brothers were pitching something a broker could put in a portfolio.',
    ],
    sources: [
      ['The trust’s original filing with the SEC', 'https://www.sec.gov/Archives/edgar/data/1579346/000119312513279830/0001193125-13-279830-index.htm'],
    ],
  },
  {
    id: "satoshidice-sold",
    title: "SatoshiDICE sells for 126,315 bitcoin",
    date: "July 17, 2013",
    paragraphs: [
      "Voorhees posted the sale price to the forum where he had offered shares in the game. The business that had taken bets in bitcoin was changing hands for bitcoin, too. The sale announcement said holders’ outstanding shares would be bought back.",
    ],
    sources: [
      ["Voorhees’s sale announcement", "https://bitcointalk.org/index.php?topic=101902.msg2751536#msg2751536"],
      ["SEC order recording the offering and sale announcement", "https://www.sec.gov/files/litigation/admin/2014/33-9592.pdf"],
    ],
  },
  {
    id: 'ripple-labs-name',
    title: "The Ripple name moves from a network of IOUs to a cryptocurrency",
    date: 'September 2013',
    paragraphs: [
      "Ryan Fugger’s RipplePay began as a way for people to pass IOUs along a chain of people they trusted. It had no native cryptocurrency. A different team built the ledger now called the XRP Ledger in 2011 and 2012, with XRP as its native asset.",
      "Fugger handed over the Ripple name. OpenCoin, the company formed to develop the new system, became Ripple Labs in 2013. The live ledger created 100 billion XRP at launch. The company received 80 billion, and trading and sales were underway by 2013. The same name now covered a company, a network and a tradeable asset.",
    ],
    sources: [
      ["The XRP Ledger project’s account of its origins", "https://xrpl.org/about/history"],
      ["The federal court’s account of the ledger, renaming and early XRP sales", "https://nysd.uscourts.gov/sites/default/files/2023-07/SEC%20vs%20Ripple%207-13-23.pdf"],
      ["Historical research on Fugger’s RipplePay and the transfer of the name", "https://doi.org/10.1080/17530350.2020.1711532"],
    ],
  },
  {
    id: 'silk-road',
    label: 'The Silk Road arrest',
    title: 'An arrest in a San Francisco library',
    date: 'October 1, 2013',
    paragraphs: [
      'Federal agents arrested Ross Ulbricht and took down Silk Road, a marketplace that used Bitcoin and facilitated illegal drug sales. Agents seized his laptop, and prosecutors obtained warrants to seize bitcoin. The site went offline while Bitcoin’s network kept running.',
      'A jury convicted Ulbricht in 2015. He received a full presidential pardon on January 21, 2025.',
    ],
    sources: [
      ['Justice Department account of the arrest and seizures', 'https://www.justice.gov/usao-sdny/pr/manhattan-us-attorney-announces-seizure-additional-28-million-worth-bitcoins-belonging'],
      ['Justice Department account of the verdict and sentence', 'https://www.justice.gov/usao-sdny/pr/ross-ulbricht-aka-dread-pirate-roberts-sentenced-manhattan-federal-court-life-prison'],
      ['The January 2025 pardon', 'https://www.justice.gov/pardon/media/1386096/dl'],
    ],
  },
  {
    id: 'vancouver-bitcoin-atm',
    label: 'A Bitcoin cash machine opens in Vancouver',
    title: 'A Vancouver coffee shop gets a Bitcoin cash machine',
    date: 'October 29, 2013',
    paragraphs: [
      'A Robocoin machine opened in a downtown Waves Coffee House. A customer could put in Canadian dollars and receive bitcoin in a wallet. The machine put an exchange on a shop floor where a passerby could try it.',
    ],
    sources: [['Global News’ report from the Vancouver launch', 'https://globalnews.ca/news/932616/worlds-first-bitcoin-atm-comes-to-vancouver/']],
  },
  {
    id: 'bitcoin-senate-hearing',
    label: 'Bitcoin goes to the U.S. Senate',
    title: 'The Senate hears from the Bitcoin Foundation after Silk Road',
    date: 'November 18, 2013',
    paragraphs: [
      'A month after Silk Road went offline, senators brought the Justice Department, financial regulators and the Bitcoin Foundation into the same hearing. Foundation lawyer Patrick Murck made the case for uses beyond crime. The hearing title, Beyond Silk Road, captured the problem. In Washington, Bitcoin’s first big story was the market federal agents had just shut down.',
    ],
    sources: [
      ['The Senate hearing, witnesses and testimony', 'https://www.hsgac.senate.gov/hearings/beyond-silk-road-potential-risks-threats-and-promises-of-virtual-currencies/'],
      ['The full hearing transcript', 'https://www.govinfo.gov/app/details/CHRG-113shrg86636/context'],
    ],
  },
  {
    id: 'overstock-bitcoin',
    label: 'Overstock adds Bitcoin checkout',
    title: 'Overstock lets shoppers pay in bitcoin',
    date: 'January 9, 2014',
    paragraphs: [
      'Someone shopping for a rug or a television could choose bitcoin at checkout. Coinbase processed the payment and could convert it to dollars for the retailer. Shoppers got a place to spend bitcoin while the shop could keep pricing goods and paying suppliers in dollars.',
    ],
    sources: [['Coinbase’s launch announcement with Overstock', 'https://www.coinbase.com/blog/coinbase-and-overstock-com-announce-largest-bitcoin-merchant-integration-to']],
  },
  {
    id: 'vitalik-proposes-ethereum',
    label: 'Vitalik Buterin proposes Ethereum',
    title: 'A new prophet appears. Vitalik Buterin wants a world computer.',
    date: 'January 23, 2014',
    paragraphs: [
      'At nineteen, Bitcoin Magazine co-founder Vitalik Buterin took Ethereum public. He had drafted the idea the previous November. What if people could put a program on a shared ledger and have computers around the world enforce it?',
      'Imagine a group pooling money under a rule that says three members have to approve a withdrawal. Ethereum would let a developer write that rule into a program that holds the funds. Buterin wanted one network where people could publish their own rules for new applications.',
    ],
    sources: [
      ['Buterin’s announcement and account of the first draft', 'https://blog.ethereum.org/2014/01/23/ethereum-now-going-public'],
      ['Watch Buterin present Ethereum in Miami', 'https://www.youtube.com/watch?v=l9dpjN3Mwps'],
      ['The Ethereum whitepaper', 'https://ethereum.org/whitepaper/'],
    ],
  },
  {
    id: 'mt-gox',
    label: 'Mt. Gox',
    title: 'Mt. Gox shuts down with customers’ bitcoin out of reach',
    date: 'February 28, 2014',
    paragraphs: [
      'Customers at Mt. Gox could see a balance they could no longer withdraw. In Tokyo, the exchange applied for court protection and customers had to file claims. On Bitcoin, access to a coin came down to who held the key. On Mt. Gox, customers depended on the exchange to send it for them.',
    ],
    sources: [
      ['The Mt. Gox trustee’s report', 'https://www.mtgox.com/img/pdf/20140723_report_en.pdf'],
    ],
  },
  {
    id: 'the-next-maintainer',
    label: 'Gavin hands off',
    title: 'A new maintainer takes the job',
    date: 'April 2014',
    paragraphs: [
      'Gavin Andresen handed the lead maintainer role to Wladimir van der Laan and stayed on as a contributor. The handoff left Gavin with privileges in the GitHub organization.',
      'Who had the job and who had the keys were two different questions. In another two years that difference would matter.',
    ],
    sources: [
      ['2016 SEC filing describing the 2014 handoff', 'https://www.sec.gov/comments/sr-batsbzx-2016-30/batsbzx201630-19.pdf'],
      ['Wladimir van der Laan’s account of Gavin’s repository privileges', 'https://laanwj.github.io/2016/05/06/hostility-scams-and-moving-forward.html'],
    ],
  },
  {
    id: 'rise-of-bitcoin-premiere',
    label: 'Bitcoin goes to Tribeca',
    title: 'Early Bitcoin takes the screen at Tribeca',
    date: 'April 23, 2014',
    paragraphs: [
      'Nicholas Mross followed his brother Daniel, a programmer who had started mining and trading bitcoin at home. The Rise and Rise of Bitcoin brought an audience at New York’s Tribeca Film Festival into that world, with appearances by Charlie Shrem, Erik Voorhees and the people building its first businesses.',
      'After the credits, Shrem joined the Mross brothers onstage to answer questions. The audience could ask an early exchange operator directly about the currency they had just seen on screen.',
    ],
    sources: [
      ['The filmmakers’ premiere announcement', 'https://bitcoindoc.com/blog/details/8384/were-proud-to-announce'],
      ['Tribeca’s program and cast list', 'https://tribecafilm.com/festival/archive/53286d0ab57ce982ad000163-rise-and-rise-of-bitcoin'],
      ['Tribeca reports on the discussion after the screening', 'https://tribecafilm.com/news/7-things-we-learned-at-the-rise-and-rise-of-bitcoin-q-and-a-charlie-shrem'],
    ],
  },
  {
    id: 'foundation-board-election',
    label: 'Lee and Pierce join the Foundation board',
    title: 'A Chinese exchange chief and a former child actor join the board',
    date: 'May 9, 2014',
    paragraphs: [
      'Charlie Shrem and Mark Karpelès left the Foundation’s board after Shrem’s arrest and the collapse of Mt. Gox. Industry members elected two replacements in a runoff. Bobby Lee ran BTC China. Brock Pierce had acted in The Mighty Ducks and had moved into investing in Bitcoin companies.',
    ],
    sources: [
      ['Contemporary reporting on the election result', 'https://www.coindesk.com/markets/2014/05/09/bobby-lee-brock-pierce-join-bitcoin-foundations-board-of-directors'],
      ['Pierce on acting and the Foundation, in legislative testimony', 'https://ndlegis.gov/sites/default/files/resource/67-2021/library/hcr3024.pdf'],
    ],
  },
  {
    id: 'foundation-member-resignations',
    label: 'Foundation members resign',
    title: 'Bitcoin Foundation members quit over Pierce’s election',
    date: 'May 16, 2014',
    paragraphs: [
      'As the Foundation opened its annual conference in Amsterdam, Reuters reported that at least ten members had resigned over the vote. Some cited civil lawsuits that named Pierce and alleged sexual abuse of minors during his time at Digital Entertainment Network. Pierce denied the allegations and did not face criminal charges in the matter.',
      'Departing members also questioned the Foundation’s judgment and called for it to vet future candidates. The group paid developers and spoke publicly about Bitcoin. Its members were arguing over who should speak for them.',
    ],
    sources: [
      ['Reuters reporting, published by Malay Mail', 'https://www.malaymail.com/news/tech/gadgets/2014/05/16/bitcoin-embroiled-in-drugs-and-sex-allegations/670271'],
      ['May 16 reporting on the resignations and the earlier lawsuits', 'https://arstechnica.com/information-technology/2014/05/some-in-bitcoin-group-resign-over-new-board-members-link-to-sex-abuse/'],
      ['Pierce’s response to the Foundation board', 'https://www.coindesk.com/markets/2014/05/19/brock-pierce-to-bitcoin-foundation-i-will-not-step-down'],
    ],
  },
  {
    id: 'voorhees-sec-settlement',
    label: 'Erik Voorhees and the SEC',
    title: 'Erik Voorhees settles with the SEC over shares sold for bitcoin',
    date: 'June 3, 2014',
    paragraphs: [
      'Erik Voorhees raised money for FeedZeBirds and SatoshiDICE by selling shares to people who paid in bitcoin. The SEC said he needed to register the offerings. Voorhees agreed to a $35,000 penalty and to give up about $15,844 in profits, without admitting or denying the findings.',
    ],
    sources: [
      ['The SEC’s Voorhees settlement', 'https://www.sec.gov/newsroom/press-releases/2014-111'],
    ],
  },
  {
    id: 'bitshares-launch',
    title: "BitShares uses a ledger to run an exchange",
    date: 'July 19, 2014',
    paragraphs: [
      "Dan Larimer and his collaborators set out to let people trade digital assets on a shared ledger. BitShares X put exchange orders on-chain and used elected block producers. Larimer had raised the problem of quick payments with Satoshi. Here he chose to change who writes the blocks.",
    ],
    related: [["Larimer and Satoshi debate speed", "bytemaster-vs-satoshi"]],
    sources: [
      ["BitShares’ project history and release chronology", "https://docs.bitshares.org/en/latest/technology/history_bitshares.html"],
    ],
  },
  {
    id: 'tether-on-omni',
    label: 'Tether on Omni',
    title: 'A dollar token rides on Bitcoin',
    date: 'October 6, 2014',
    paragraphs: [
      'Tether began issuing its dollar token, later known as USDT, on Omni, a layer that recorded token activity using Bitcoin transactions. Traders could move a dollar-denominated balance between participating exchanges without sending a bank wire for each transfer.',
      'An exchange that struggled to get a bank to handle dollars could list a market priced in Tether. A customer could sell bitcoin for a balance meant to track one U.S. dollar per token, then move it to another exchange. Bitcoin recorded the transfers. A token’s promise of redemption still depended on Tether.',
    ],
    sources: [
      ['Tether’s account of the first issuance on Omni', 'https://tether.io/news/eight-years-of-stability-and-innovation/'],
      ['Tether’s account of its original use between exchanges', 'https://tether.io/our-story/'],
      ['Stablecoin market history on exchanges and access to dollar banking', 'https://www.tbstat.com/wp/uploads/2021/03/20210310_Stablecoin_Report_v1.0.pdf'],
      ['New York’s findings on Bitfinex and Tether’s banking access', 'https://ag.ny.gov/sites/default/files/2021.02.17_-_settlement_agreement_-_execution_version.b-t_signed-c2_oag_signed.pdf'],
    ],
  },
  {
    id: 'who-pays',
    label: 'Who funds the work?',
    title: 'Adam Back and fellow researchers start Blockstream',
    date: 'October 23, 2014',
    paragraphs: [
      'Adam Back, Gregory Maxwell (nullc), Pieter Wuille and other researchers published a sidechains paper. Its pitch was to let other networks experiment while changes to Bitcoin’s base rules stayed conservative. Several of the authors founded Blockstream. Some of its engineers also maintained Bitcoin Core.',
      'A salary changes what someone can afford to work on. Bitcoin paid miners for producing blocks. It had no built-in budget for the people maintaining the software. The teams competing to shape the network had to find their own money.',
    ],
    sources: [
      ['Blockstream’s founding case', 'https://blog.blockstream.com/en-why-we-are-co-founders-of-blockstream/'],
      ['Sidechains paper', 'https://blockstream.com/sidechains.pdf'],
      ['Blockstream funding timeline', 'https://blockstream.com/about'],
      ['Blockstream’s account of its Bitcoin Core work', 'https://blockstream.com/'],
    ],
  },
  {
    id: 'blockstream-seed',
    label: 'Blockstream’s seed round',
    title: 'Blockstream raises $21 million',
    date: 'November 17, 2014',
    paragraphs: [
      'Reid Hoffman, Khosla Ventures and Real Ventures led the seed round. Max Levchin was also a named investor. Both Hoffman and Levchin had held senior roles at PayPal, and the announcement named them in their own right. Other backers included Nicolas Berggruen, Crypto Currency Partners, Future Perfect Ventures, Danny Hillis, Innovation Endeavors, Mosaic Ventures, Ray Ozzie, Ribbit Capital and Jerry Yang’s AME Cloud Ventures.',
      'A company could pay people to spend years on sidechains. Bitcoin had no standing budget to pay a team to study what it would take to fit more everyday payments on the shared chain.',
    ],
    sources: [
      ['Blockstream’s seed round announcement and investor list', 'https://blog.blockstream.com/en-blockstream-closes-21m-seed-round/'],
      ['PayPal’s prospectus names Levchin and Hoffman as executives', 'https://www.paypalobjects.com/html/PayPal_Prospectus.pdf'],
    ],
  },
  {
    id: 'bitinstant-sentencing',
    label: 'The BitInstant case',
    title: 'A New York judge sends BitInstant’s Charlie Shrem to prison',
    date: 'December 19, 2014',
    paragraphs: [
      'Robert Faiella sold bitcoin to buyers on Silk Road under the name BTCKing. He filled orders through the New York exchange BitInstant. Charlie Shrem, its former chief executive, pleaded guilty to helping operate an unlicensed money-transmitting business and received a two-year prison sentence. In Faiella’s case, the judge ruled that bitcoin could count as money under that federal law.',
    ],
    sources: [
      ['The court’s August ruling in United States v. Faiella', 'https://sherloc.unodc.org/cld/uploads/res/case-law-doc/usa/2014/united-states-of-america_v__robert_m__faiella_aka_btcking_and_charlie_shrem_html/UnitedStatesvFaiella.pdf'],
      ['Manhattan U.S. Attorney’s account of Shrem’s sentence', 'https://www.justice.gov/archive/usao/nys/pressreleases/December14/ShremCharlieSentencingPR.php'],
    ],
  },
  {
    id: 'blockstream-core-maintainers',
    label: 'Core’s five maintainers',
    title: 'Two of five people with Bitcoin Core commit access co-founded Blockstream',
    date: 'Early 2015',
    paragraphs: [
      'The five names in the 2015 snapshot were Gavin Andresen, Jeff Garzik, Gregory Maxwell, Wladimir van der Laan and Pieter Wuille. Maxwell and Wuille were Blockstream co-founders. That is two of five, or 40 percent, of the people listed with commit access in that snapshot.',
      'Many other people wrote or reviewed patches. The five could merge changes into the main repository that most users relied on for releases. A release could steer what users ran by default. Each node still enforced the rules of the software its operator chose.',
    ],
    sources: [
      ['Narayanan and colleagues’ early-2015 roster, chapter 7', 'https://www.cs.cmu.edu/~rdriley/330/papers/princeton_bitcoin_book.pdf#page=196'],
      ['Blockstream names Wuille among its founders', 'https://blockstream.com/about'],
      ['Blockstream describes Maxwell’s role as co-founder and CTO', 'https://blog.blockstream.com/en-blockstream-bids-farewell-to-gregory-maxwell/'],
    ],
  },
  {
    id: 'bitcoin-core-mit',
    label: 'Bitcoin Core developers move to MIT',
    title: 'MIT takes over funding three Bitcoin Core developers',
    date: 'April 22, 2015',
    paragraphs: [
      'Board member Olivier Janssens called the Bitcoin Foundation effectively bankrupt. Its leadership disputed parts of his account and discussed how to keep paying for development. Within weeks, Gavin Andresen, Wladimir van der Laan and Cory Fields announced they were joining MIT’s Digital Currency Initiative.',
      'The network kept making blocks while the people maintaining the software looked for a new home. Their salaries came from institutions that decided the work was worth paying for.',
    ],
    sources: [
      ['MIT’s announcement naming the three developers', 'https://medium.com/mit-media-lab-digital-currency-initiative/welcome-to-the-mit-media-lab-gavin-wlad-and-cory-977ae418c084'],
      ['The Foundation’s internal debate and its response', 'https://www.coindesk.com/markets/2015/04/07/bitcoin-foundation-divided-over-controversial-restructuring-proposal'],
    ],
  },
  {
    id: 'ito-funding-email',
    label: 'Ito emails Epstein about MIT’s initiative',
    title: 'Joi Ito tells Jeffrey Epstein how MIT moved first',
    date: 'April 25, 2015',
    paragraphs: [
      'Three days after MIT announced the move, Media Lab director Joi Ito emailed Jeffrey Epstein that he had used “gift funds” to underwrite the Digital Currency Initiative and move quickly. Ito left the donor for those funds unnamed in the email.',
      'MIT’s later investigation documented six donations from Epstein to the Media Lab between 2013 and 2017. The email records what Ito told Epstein about the launch. The investigation establishes that Epstein funded the lab that housed the initiative.',
    ],
    sources: [
      ['April 25 email, House Oversight document 026360', 'https://epsteinexposed.com/documents/d-16371'],
      ['MIT’s independent fact-finding report on Epstein’s donations', 'https://web.mit.edu/fact2020/files/MIT-report.pdf'],
    ],
  },
  {
    id: "blocks-fill-in-bursts",
    title: "A one-megabyte block can fill before the average does",
    date: "May 2015",
    paragraphs: [
      "Gavin Andresen estimated that Bitcoin blocks were about 30–40 percent full on average. But Bitcoin finds blocks at irregular intervals. When the network went longer than usual between blocks, transactions could pile up and fill the next one even on a day that looked quiet in the averages.",
      "That was the practical question behind the capacity fight. Would Bitcoin make room for more payments on the shared ledger before congestion became routine? Or would it leave the limit in place and find ways to keep payments from needing so much of that space?",
    ],
    sources: [
      ["Andresen’s May arguments, preserved in the Bitcoin Journal", "https://bitcoinwords.github.io/cy15m5"],
      ["His later proposal to raise the limit, BIP 101", "https://bitcoin.org/bip/101/"],
    ],
  },
  {
    id: 'bitcoin-xt',
    label: 'Bitcoin XT',
    title: 'Gavin Andresen and Mike Hearn propose room for more payments',
    date: 'June 22–August 15, 2015',
    paragraphs: [
      'Bitcoin records payments in batches called blocks. Each block could hold only one megabyte of data. When a block filled up, a payment that missed it had to wait. Gavin Andresen proposed raising the limit to eight megabytes. Mike Hearn built the proposal into Bitcoin XT.',
      'XT could make new rules available for people to run. It still needed miners to signal for the change. Publishing code and getting a network to follow it were very different jobs.',
    ],
    sources: [
      ['Gavin Andresen’s BIP 101', 'https://github.com/bitcoin/bips/blob/master/bip-0101.mediawiki'],
      ['Mike Hearn’s Bitcoin XT 0.11A announcement', 'https://mirror.b10c.me/lists/bitcoindev/CADWuND3x3iF%3DL8UmtZkgp_Tu%2BbfLAeG6vNFV8c0tBVeFgj1%2B1w%40mail.gmail.com/T/'],
    ],
  },
  {
    id: 'the-bitlicense',
    label: 'New York’s BitLicense',
    title: 'New York licenses virtual-currency businesses',
    date: 'June 24, 2015',
    paragraphs: [
      'New York’s BitLicense took effect. It required a license for covered virtual-currency business activity, including services that transmit or hold other people’s funds. A network could let anyone publish a payment while the businesses people used to reach it faced licensing rules.',
    ],
    sources: [
      ['New York Department of Financial Services, licensing history', 'https://www.dfs.ny.gov/virtual_currency_businesses'],
    ],
  },
  {
    id: 'ethereum-frontier',
    label: 'Ethereum starts its own ledger',
    title: 'Ethereum turns on the world computer',
    date: 'July 30, 2015',
    paragraphs: [
      'Ethereum’s team released Frontier and started a ledger of its own. Developers could publish programs called smart contracts. The computers running Ethereum would check the results, and users paid in ether for the work they asked the network to do.',
      'Buterin wrote the original proposal. Co-founder Gavin Wood formalized the rules the software would follow. The network started out using proof of work, so miners competed to add blocks.',
    ],
    sources: [
      ['The Ethereum Foundation’s Frontier launch announcement', 'https://blog.ethereum.org/2015/07/30/ethereum-launches'],
      ['Ethereum’s account of its founders and early network', 'https://ethereum.org/ethereum-history-founder-and-ownership/'],
    ],
  },
  {
    id: 'the-forums-split',
    label: 'The forums split',
    title: 'Who gets to talk about Bitcoin?',
    date: 'August 2015',
    paragraphs: [
      'As Bitcoin XT shipped, r/Bitcoin moderator theymos said the subreddit would treat promotion of XT as promotion of a competing currency. On BitcoinTalk, the fight was over whether XT threads belonged in the main Bitcoin boards or in the altcoin section. XT still followed the Bitcoin ledger while it waited for its proposed rules to activate.',
      'Big-block supporters called the restrictions censorship. They could take the debate to r/BitcoinXT or r/btc, but a user still reading the main forums was less likely to hear that XT existed, find the download, or learn why they might run it. XT needed people to choose the software. The places where those people already looked for Bitcoin news could decide whether they saw it at all.',
      'This was a Ship of Theseus question in software. Change enough planks and is it still the same ship? XT shared Bitcoin’s past transactions. Its supporters thought making room for more payments kept faith with the original purpose. Its critics argued that changing the rules this way could make it a different system. Did its identity come from the shared history, the rules, the purpose, or the people who chose to keep using it?',
    ],
    sources: [
      ['Theymos’s August r/Bitcoin moderation announcement', 'https://www.reddit.com/r/Bitcoin/comments/3h9cq4/its_time_for_a_break_about_the_recent_mess/'],
      ['The contemporary BitcoinTalk debate over moving XT threads', 'https://bitcointalk.org/index.php?topic=1151603.0'],
      ['The r/btc moderators’ account of the migration', 'https://www.reddit.com/r/btc/comments/9lfjrb/frequently_asked_questions_and_information_thread/'],
    ],
  },
  {
    id: 'the-other-roadmap',
    label: 'SegWit and payment channels',
    title: 'Bitcoin Core bets on payment channels',
    date: 'December 7, 2015',
    paragraphs: [
      'Gregory Maxwell, who posted as nullc, laid out a roadmap built around Segregated Witness and payment channels. SegWit changed how signature data counted toward the block limit. Payment channels could let people make many payments while recording fewer of them on the shared chain.',
      'Both plans had costs. Bigger blocks would give more payments room to settle directly, and the people running nodes would have more data to download and check. Core wanted to keep those costs low so more people could verify Bitcoin for themselves. Its plan asked people making repeat payments to lock funds in a channel and use the chain mainly to open and settle it. The disagreement was over who should pay for more capacity, and which payments should use the space every node has to check.',
    ],
    sources: [
      ['Gregory Maxwell’s capacity roadmap', 'https://bitcoincore.org/en/2015/12/07/roadmap/'],
      ['Bitcoin Core’s capacity FAQ', 'https://bitcoincore.org/en/2015/12/23/capacity-increases-faq/'],
    ],
  },
  {
    id: 'maxwell-questions-wright',
    title: 'Gregory Maxwell questions the keys behind the first Wright story',
    date: 'December 9, 2015',
    paragraphs: [
      'After Wired and Gizmodo reported that Craig Wright might be Satoshi, Bitcoin developer Gregory Maxwell posted as nullc about a digital key used to support the story. He pointed to settings in the key that did not fit its stated age and to older records that did not show it. A date attached to a key could be set by the person generating it.',
    ],
    related: [['The High Court rules on Wright’s claim', 'the-london-case']],
    sources: [['The New Yorker’s December 2015 account of Maxwell’s findings', 'https://www.newyorker.com/business/currency/bizarre-saga-craig-wright-latest-inventor-bitcoin']],
  },
  {
    id: 'three-big-block-plans',
    label: 'Classic and Unlimited',
    title: 'Bigger blocks, different rules',
    date: 'Late 2015 through 2016',
    paragraphs: [
      'Bitcoin Classic wanted a move from one to two megabytes. Bitcoin Unlimited’s Andrew Stone proposed letting operators choose what block sizes they would accept, with ways to follow blocks that received enough mining support. XT had proposed a schedule years into the future.',
      'Even among people who wanted more payments on the main chain, agreement on the goal left a hard question. Should the limit come from a software release, an automatic schedule, or the choices of miners and node operators?',
    ],
    sources: [
      ['Bitcoin Classic’s roadmap', 'https://github.com/bitcoinclassic/documentation/blob/master/roadmap/old/roadmap2016.md'],
      ['Andrew Stone’s Bitcoin Unlimited proposal', 'https://github.com/BitcoinUnlimited/BUIP/blob/master/001.md'],
    ],
  },
  {
    id: "hearn-leaves-bitcoin",
    title: "Mike Hearn quits Bitcoin and says the experiment failed",
    date: "January 14, 2016",
    paragraphs: [
      "The developer behind Bitcoin XT wrote that he had sold his coins and was leaving Bitcoin development. He pointed to delayed payments, fees that buyers could not predict, and a community that could not agree on how to make more room. To him, those problems defeated the purpose of building a new kind of money that people could use directly.",
      "Bitcoin kept producing blocks. Hearn’s farewell shows how differently people judged the same network. It could keep working as software while a longtime developer had given up on the kind of payment system he wanted it to become.",
    ],
    sources: [
      ["Mike Hearn, The resolution of the Bitcoin experiment", "https://blog.plan99.net/the-resolution-of-the-bitcoin-experiment-dabb30201f7"],
    ],
  },
  {
    id: 'blockstream-series-a',
    label: 'Blockstream’s Series A',
    title: 'Blockstream raises another $55 million',
    date: 'February 3, 2016',
    paragraphs: [
      'Horizons Ventures, the French insurer AXA’s venture arm and Japanese technology investor Digital Garage led the round. Existing backers AME Cloud Ventures, Blockchain Capital, Future Perfect Ventures, Khosla Ventures, Mosaic Ventures and Seven Seas Venture Partners also participated. The announcement put total funding at $76 million.',
      'Blockstream said it would use the money to build its sidechain business. It had already announced Liquid, a service for moving funds between participating exchanges and brokers. By the time the block-size fight intensified, sidechains were both an engineering proposal and a business Blockstream was raising money to build.',
    ],
    sources: [
      ['Blockstream’s Series A announcement and investor list', 'https://blockstream.com/press-releases/2016-02-03-blockstream-announces-55-million-series-a-investment/'],
      ['Digital Garage on its investment and plans with financial-sector partners', 'https://www.garage.co.jp/en/pr/release/0204/'],
      ['Blockstream’s earlier announcement of Liquid', 'https://blog.blockstream.com/en-introducing-liquid'],
    ],
  },
  {
    id: 'hong-kong-roundtable',
    label: 'The Hong Kong agreement',
    title: 'Hong Kong miners and developers agree on a plan to fit more payments',
    date: 'February 21, 2016',
    paragraphs: [
      'Participants in Hong Kong backed SegWit and work on a later hard fork that was expected to allow roughly two megabytes of data excluding signatures. The signers included Jihan Wu, Luke Dashjr, Matt Corallo and Peter Todd. Adoption was conditional on broad support.',
      'The larger-block change never activated on Bitcoin. From the big-block side, the savings promised by SegWit and payment channels still left a question unanswered: how much demand could the base chain serve directly?',
    ],
    sources: [
      ['The original Hong Kong Roundtable agreement', 'https://medium.com/@bitcoinroundtable/bitcoin-roundtable-consensus-266d475a61ff'],
      ['The follow-up from the Bitcoin Foundation’s executive director', 'https://medium.com/bitcoinfoundation/which-is-better-for-bitcoins-scalability-a-bitcoin-unlimited-hard-fork-or-a-bitcoin-core-soft-86314e1acab4'],
    ],
  },
  {
    id: "steam-accepts-bitcoin",
    title: "Steam lets players buy games with bitcoin",
    date: "April 27, 2016",
    paragraphs: [
      "Valve added Bitcoin through BitPay. Players could pay from a Bitcoin wallet and add funds to their Steam balance. With BitPay in the middle, a big store could try Bitcoin payments without pricing its games in bitcoin.",
    ],
    sources: [
      ["BitPay’s launch announcement", "https://www.bitpay.com/blog/load-your-steam-wallet-using-bitcoin"],
    ],
  },
  {
    id: 'gavin-loses-access',
    label: 'Gavin loses access',
    title: 'The man Satoshi trusted loses the keys',
    date: 'May 2, 2016',
    paragraphs: [
      'Gavin publicly backed Craig Wright’s claim to be Satoshi after a private demonstration. Wladimir van der Laan wrote that the team removed Gavin’s GitHub organization privileges. He gave a concrete reason: Gavin had previously said he would give Satoshi write access if asked. Wladimir wrote that others had asked Gavin to give up those privileges before the announcement.',
      'The removal raised a question the block-size fight had made urgent. Anyone could publish a competing version. The small group with access to the familiar repository decided what could be merged there.',
    ],
    sources: [
      ['Peter Todd’s May 2 announcement, preserved by Bitcoin.com', 'https://news.bitcoin.com/andresen-denies-hacking-github-limited/'],
      ['Wladimir’s account, written that week', 'https://laanwj.github.io/2016/05/06/hostility-scams-and-moving-forward.html'],
      ['Gavin’s original post and later correction, preserved in the archive', 'https://bitcoin-institute.pages.dev/entries/web-document/gavin-andresen/2016-05-02-satoshi/'],
    ],
  },
  {
    id: 'ethereum-dao-drain',
    label: 'The DAO loses control of its ether',
    title: 'A bug drains more than 3.6 million ether from The DAO',
    date: 'June 17, 2016',
    paragraphs: [
      'The DAO was an investment fund whose rules were written as Ethereum programs. A flaw let someone move more than 3.6 million ether out of the shared fund. A waiting period gave the community time to decide whether to intervene.',
      'The network executed the program as written. What should happen when the rules people agreed to in plain language diverge from the rules their software actually runs?',
    ],
    sources: [
      ['Buterin’s warning published during the attack', 'https://blog.ethereum.org/2016/06/17/critical-update-re-dao-vulnerability'],
      ['Ethereum’s timeline of the DAO fork', 'https://ethereum.org/ethereum-forks/#dao-fork'],
    ],
  },
  {
    id: 'ethereum-dao-fork',
    label: 'Ethereum and Ethereum Classic split',
    title: 'Ethereum splits over who can move the money back',
    date: 'July 20, 2016',
    paragraphs: [
      'An Ethereum upgrade moved the affected ether into a recovery contract so DAO token holders could claim it. Some miners and users continued under the previous rules. Their chain became Ethereum Classic.',
      'Both chains shared the same history up to the split. The community had to decide what to do about the lost funds and then choose which rules to run.',
    ],
    sources: [
      ['Buterin’s announcement after the hard fork', 'https://blog.ethereum.org/en/2016/07/20/hard-fork-completed'],
      ['Ethereum’s timeline of the fork and the split', 'https://ethereum.org/ethereum-forks/#dao-fork'],
    ],
  },
  {
    id: 'bitcoin-development-grant',
    label: 'The Bitcoin Development Grant',
    title: 'Backers announce $1.2 million for Bitcoin development',
    date: 'November 17, 2016',
    paragraphs: [
      'Bitmain, Bitcoin.com and other industry participants backed the $1.2 million Bitcoin Development Grant to support protocol work across different teams.',
      'Bitcoin paid miners for finding blocks. It paid nothing automatically to the people working out how more payments could fit. Better rules would benefit every miner, exchange and wallet, even the ones that paid nothing to build them. Each business could wait for someone else to foot the bill. That is a public-goods problem and a market failure.',
      'By August 2017, Amaury Séchet said the grant had sponsored his scaling research. He described it as support for the research itself, which gave him room to pursue the work that preceded Bitcoin ABC.',
    ],
    sources: [
      ['The November 2016 grant announcement', 'https://news.bitcoin.com/bitcoin-community-create-1-2ml-grant/'],
      ['Amaury on what the grant paid for, August 2017', 'https://bitcoinmagazine.com/technical/future-bitcoin-cash-interview-bitcoin-abc-lead-developer-amaury-sechet'],
    ],
  },
  {
    id: 'unlimited-under-pressure',
    label: 'Bitcoin Unlimited under pressure',
    title: 'Bitcoin Unlimited bugs cost a block reward and knock hundreds of nodes offline',
    date: 'January 29–March 14, 2017',
    paragraphs: [
      'Bitcoin Unlimited had won support from large mining pools. In January, its software produced a block for Bitcoin.com that the network rejected. The pool lost the reward and fees for that block. In March, a separate vulnerability took hundreds of Bitcoin Unlimited nodes offline. Bitcoin.com’s pool reported that it kept mining through the outage.',
      'Jonathan Toomim, who worked on Bitcoin Classic, recalls that work on a smaller, deliberate fork picked up again after the crashes. Bitcoin Unlimited had helped bring big-block miners and developers together. The eventual split also depended on people writing the new rules, miners choosing to run them, and the August deadline.',
    ],
    sources: [
      ['Bitcoin Unlimited’s January incident review', 'https://bitco.in/forum/threads/buir-2017-01-29-statement-regarding-excessive-block-by-bitcoin-unlimited-software-29-jan-2017.1790/'],
      ['Pool and developer accounts of the March outage', 'https://news.bitcoin.com/unlimited-hashrate-increase-while-remote-crash-bug-reported-exploited-and-fixed-in-bitcoin-speed/'],
      ['Jonathan Toomim’s account of the Minimum Viable Fork', 'https://www.reddit.com/r/btc/comments/bvj08f/an_incomplete_history_of_the_bitcoin_cashs_origin/'],
    ],
  },
  {
    id: 'extension-blocks-2017',
    label: 'The extension blocks proposal',
    title: 'Extension blocks offer extra room without a hard fork',
    date: 'April 3, 2017',
    paragraphs: [
      'Christopher Jeffrey, Joseph Poon, Fedor Indutny and Stephen Pair put forward a design that linked an extra block of transactions to each regular Bitcoin block. Old software could keep following the regular blocks. Upgraded software could also check the extra ones.',
      'Amaury Séchet recalls working on that approach because so many people opposed a hard fork. He says support moved to SegWit2x after the New York Agreement. He dropped the extension-block work and turned the client toward a separate chain that could accept larger blocks directly.',
    ],
    related: [['The Bitcoin ABC repository appears', 'bitcoin-abc-early-work']],
    sources: [
      ['The extension blocks proposal and prototype', 'https://github.com/tothemoon-org/extension-blocks/blob/master/spec.md'],
      ['Séchet recounts how he started Bitcoin ABC at 7:58–10:52', 'https://bitcoin-takeover.com/transcripts/s15-e28-amaury-sechet-deadalnix-on-forking-bitcoin-big-blocks-scaling/'],
    ],
  },
  {
    id: 'asicboost-debate',
    title: "ASICBoost turns a mining shortcut into a fight over SegWit",
    date: 'April 5, 2017',
    paragraphs: [
      "Timo Hanke and Sergio Demian Lerner published ASICBoost in 2016. Their method let mining chips reuse part of a calculation, potentially lowering the cost of mining. In April 2017, Gregory Maxwell said he had seen evidence that a manufacturer had built support for a hidden form of the technique into its chips. He argued that SegWit would interfere with that form of it.",
      "Bitmain said it had tested ASICBoost and denied using it on Bitcoin’s live network at the time. The incentive was real. A rule change that takes away a cost advantage can cost a miner money. The dispute was over whether anyone was using that advantage on Bitcoin and whether it explained resistance to SegWit.",
    ],
    sources: [
      ["Hanke and Lerner’s ASICBoost paper", "https://blog.bitmex.com/wp-content/uploads/2017/09/AsicBoostWhitepaperrev5.pdf"],
      ["Maxwell’s April 5 proposal and the replies", "https://www.learnbitcoin.com/archive/t/2017/bip-proposal-inhibiting-a-covert-attack-on-the-bitcoin-pow-function"],
      ["Jihan Wu’s response and Bitmain’s statement", "https://www.coindesk.com/markets/2017/04/06/bitcoins-new-controversy-the-asicboost-allegations-explained"],
    ],
  },
  {
    id: 'dragons-den',
    title: "Dragon’s Den comes into view",
    date: 'April 7, 2017',
    paragraphs: [
      "During the ASICBoost row, Lightning co-author Joseph Poon accused Bitcoin Core supporters of coordinating public messaging in a private channel. An April 7 post pointed to a January recording of BitTorrent creator Bram Cohen. His screen briefly showed a Slack channel called #dragonsden.",
      "The clip shows a private discussion among some people in the block-size fight. It gives a brief view of a room that ordinary forum readers couldn’t see.",
    ],
    related: [["The ASICBoost dispute", "asicboost-debate"]],
    sources: [
      ["Cohen’s talk recording, starting at 14:26", "https://www.youtube.com/watch?v=aYG0NxoG7yw&t=866s"],
      ["The contemporary April 7 post and screen capture", "https://telegra.ph/Inside-the-Dragons-Den-Bitcoin-Cores-Troll-Army-04-07"],
      ["Samson Mow mentions Dragon’s Den in a later interview", "https://www.stephanlivera.com/20"],
    ],
  },
  {
    id: 'bitcoin-abc-early-work',
    label: 'Bitcoin ABC takes shape',
    title: 'Bitcoin ABC starts as Adjustable Blocksize Cap',
    date: 'May 1, 2017',
    paragraphs: [
      'GitHub records the Bitcoin ABC repository as created on May 1. In his May 7 notes, Freetrader described Amaury Séchet’s fork of Bitcoin Core 0.14 as a starting point for an Adjustable Blocksize Cap. Freetrader was already helping fix failing tests.',
      'The name described what the team wanted to make possible. An operator could choose a block-size ceiling in the client. The first downloadable release came in July. The Bitcoin Cash ledger split followed in August.',
    ],
    related: [['The first Bitcoin ABC release', 'bitcoin-abc-first-release']],
    sources: [
      ['GitHub’s repository creation record', 'https://api.github.com/repos/Bitcoin-ABC/bitcoin-abc'],
      ['Freetrader’s May 7 account of the early code', 'https://ftrader.github.io/posts/weekly_musings/20170507-weekly-musing-005-1.html'],
      ['Bitcoin ABC explains its name and its approach to the cap', 'https://www.bitcoinabc.org/2018-09-07-bitcoin-abc-and-the-block-size-limit/'],
    ],
  },
  {
    id: 'coinbase-adds-litecoin',
    title: "Coinbase puts Litecoin in front of everyday buyers",
    date: 'May 3, 2017',
    paragraphs: [
      "Coinbase added Litecoin to its website and mobile apps while its creator, Charlie Lee, was still a director of engineering there. The Litecoin Foundation says Lee first asked whether Coinbase would support the coin in 2013, before joining the company. Coinbase’s May 2017 announcement is by Ankur Nandwani.",
      "A listing could turn a coin that traded on specialist exchanges into one anyone with a Coinbase account could buy. It also raised a question that would recur across the industry. How should an exchange handle a listing when an employee helped create the asset?",
    ],
    sources: [
      ["Coinbase’s retail launch announcement", "https://www.coinbase.com/blog/coinbase-adds-support-for-litecoin"],
      ["The Litecoin Foundation on Lee’s 2013 approach to Coinbase", "https://litecoin.com/news/10-things-you-probably-didnt-know-about-litecoin"],
    ],
  },
  {
    id: 'new-york-agreement',
    label: 'The New York Agreement',
    title: 'New York companies and miners back two ways to fit more payments',
    date: 'May 23, 2017',
    paragraphs: [
      'Digital Currency Group published a deal to make room for more Bitcoin payments. Businesses and miners backed speeding up SegWit, a change in how payment records fit into a block. They also wanted to double the block-size limit within six months. Together those changes were called SegWit2x. Another group was already preparing Bitcoin Cash.',
    ],
    sources: [
      ['Digital Currency Group’s statement and signers', 'https://dcgco.medium.com/bitcoin-scaling-agreement-at-consensus-2017-133521fe9a77'],
    ],
  },
  {
    id: 'bitcoin-abc-first-release',
    label: 'The first Bitcoin ABC release',
    title: 'Bitcoin ABC publishes its first builds',
    date: 'July 1, 2017',
    paragraphs: [
      'Amaury Séchet presented Bitcoin ABC at the Future of Bitcoin conference in Arnhem. Freetrader recorded July 1 as the first release. Both developers built binaries independently and got matching checksums. People now had a client they could download and inspect before the August split.',
    ],
    related: [['Bitcoin Cash begins', 'bitcoin-cash']],
    sources: [
      ['Freetrader’s first release record and signed checksums', 'https://ftrader.github.io/posts/weekly_musings/20170702-weekly-musing-013-1.html'],
      ['Watch Amaury Séchet present Bitcoin ABC in Arnhem', 'https://www.youtube.com/watch?v=By0w43NQdiY'],
    ],
  },
  {
    id: 'ico-boom',
    label: 'The ICO boom',
    title: 'Projects sell tokens to raise money. The SEC weighs in.',
    date: 'July 25, 2017',
    paragraphs: [
      'An initial coin offering, or ICO, let a project raise money by selling newly created tokens. Ethereum made it easy to sell them against ether. In the middle of the ICO boom, the U.S. Securities and Exchange Commission concluded that the tokens sold by one project, The DAO, were securities. Selling a token over the internet could still count as selling an investment.',
    ],
    sources: [
      ['The SEC’s July 2017 report and announcement', 'https://www.sec.gov/newsroom/press-releases/2017-131'],
    ],
  },
  {
    id: 'ellithorpe-visits-chancellor',
    label: 'Josh Ellithorpe asks for help',
    title: 'Days before the fork, Josh Ellithorpe asks for another pair of hands',
    date: 'Late July 2017',
    paragraphs: [
      'A few days before Bitcoin Cash split, Coinbase engineer Josh Ellithorpe came over to see Shammah Chancellor. They knew each other from the #macfilez IRC channel. Years earlier, Chancellor had introduced him to Amaury Séchet at a Bay Area party while Séchet was working at Facebook.',
      'Chancellor remembers Ellithorpe telling him that plenty of people were weighing in on Bitcoin ABC and too few were helping Séchet do the work. He asked Chancellor to get involved.',
    ],
    sources: [
      ['Watch Ellithorpe discuss integrating BCH at Coinbase', 'https://www.youtube.com/watch?v=DUWz8pIPRWw'],
    ],
  },
  {
    id: 'august-deadline',
    label: 'The August deadline',
    title: 'Who can set the day?',
    date: 'August 1, 2017',
    paragraphs: [
      'BIP 148 asked node operators to start rejecting blocks that failed to signal for SegWit during a fixed window. The proposal came from the pseudonymous Shaolinfry. Luke Dashjr explained how to support it and made it available in Bitcoin Knots. It gave ordinary operators a way to put pressure on miners, with the risk that their software would follow a different chain.',
      'Mining hardware maker Bitmain backed a contingency plan for a split. The fight that looked like a disagreement about megabytes was now about which groups could set a deadline others would have to live with.',
    ],
    sources: [
      ['Luke Dashjr on running BIP 148 in Bitcoin Knots', 'https://medium.com/@lukedashjr/how-you-can-help-ensure-bip148-is-a-success-2fb63bf5114f'],
      ['BIP 148 and its activation window', 'https://github.com/bitcoin/bips/blob/master/bip-0148.mediawiki'],
      ['Amaury Séchet on the contingency plan', 'https://bitcoinmagazine.com/technical/future-bitcoin-cash-interview-bitcoin-abc-lead-developer-amaury-sechet'],
    ],
  },
  {
    id: 'bitcoin-cash',
    label: 'Bitcoin Cash',
    title: 'The argument becomes two chains',
    date: 'August 1, 2017',
    paragraphs: [
      'Amaury Séchet left distributed systems work at Facebook to work on Bitcoin full-time. He led the development of Bitcoin ABC and presented it in Arnhem. On August 1, people ran the new rules and Bitcoin Cash split from Bitcoin, with room for more transactions on the base chain.',
      'The fork raised the block limit to 8 MB. It also required a new way to sign BCH payments, SIGHASH_FORKID, so someone could not copy a newly signed payment to the other chain. ABC implemented the launch rules. Other projects with their own copies of Bitcoin Core’s code made releases that could follow the same chain. Every new rule then had to match across the programs that enforced it.',
    ],
    sources: [
      ['BIP 148', 'https://github.com/bitcoin/bips/blob/master/bip-0148.mediawiki'],
      ['Watch Amaury Séchet present Bitcoin ABC in Arnhem', 'https://www.youtube.com/watch?v=By0w43NQdiY'],
      ['Amaury Séchet on Bitcoin ABC and the fork', 'https://bitcoinmagazine.com/technical/future-bitcoin-cash-interview-bitcoin-abc-lead-developer-amaury-sechet'],
      ['Peter Rizun’s fixed-height proposal', 'https://github.com/BitcoinUnlimited/BUIP/blob/master/055.md'],
      ['Garzik, Harding and Johannsson’s proposal for voting on the block limit', 'https://github.com/bitcoin/bips/blob/master/bip-0100.mediawiki'],
      ['The original fork specification, including its signing rules', 'https://www.reference.cash/protocol/forks/bch-uahf'],
      ['Bitcoin Cash fork record', 'https://www.irs.gov/pub/irs-wd/202114020.pdf'],
    ],
    parallel: {
      title: 'Bitcoin ABC launches the fork. Other clients add support.',
      events: [
        {
          date: 'July 1, 2017', title: 'Bitcoin ABC', id: 'abc-july-2017',
          summary: 'Amaury Séchet presented Bitcoin ABC in Arnhem. Freetrader recorded the initial release and published checksums for subsequent builds.',
          source: 'https://ftrader.github.io/posts/weekly_musings/20170702-weekly-musing-013-1.html',
        },
        {
          date: 'July 28, 2017', title: 'Bitcoin Unlimited', id: 'unlimited-july-2017',
          summary: 'Bitcoin Unlimited prepared a BUcash build for the upcoming fork. Andrew Stone and Andrea Suisani independently built matching Mac binaries from the same source.',
          source: 'https://ftrader.github.io/posts/bitcoin_unlimited/20170728-bitcoin-unlimited-0001-1.html',
        },
        {
          date: 'August 2017', title: 'Bitcoin Classic', id: 'classic-august-2017',
          summary: 'Tom Zander’s Bitcoin Classic added an option for its users to run the Bitcoin Cash rules.',
          source: 'https://bitcoinclassic.com/news/release138.html',
        },
        {
          date: 'August 25, 2017', title: 'Bitcoin XT', id: 'xt-august-2017',
          summary: 'Tom Harding published an XT release set to follow the Bitcoin Cash chain by default.',
          source: 'https://github.com/bitcoinxt/bitcoinxt/releases/tag/v0.11G2',
        },
      ],
    },
  },
  {
    id: 'genesis-block-bch',
    title: "A miner writes a Hong Kong street address into Bitcoin Cash",
    date: 'August 1, 2017',
    paragraphs: [
      "ViaBTC mined the first two Bitcoin Cash blocks. In the third, the miner wrote a message pointing to Genesis Block at 269–273 Hennessy Road in Wan Chai. Jonathan Bier and BitMEX co-founder Ben Delo followed the address the next day and found a space still under construction. Bier identifies its owner as miner Peter Ng.",
      "The new chain was barely hours old. Someone was already using it to send people to a place they could meet in person.",
    ],
    related: [["Genesis Block opens its doors", "genesis-block-opens"]],
    sources: [
      ["Block 478,561 and the miner’s message", "https://www.blockchain.com/en/explorer/blocks/bch/478561"],
      ["Jonathan Bier’s firsthand account of following the address", "https://farside.co.uk/the-blocksize-war-chapter-19-bitcoin-cash/"],
    ],
  },
  {
    id: 'blockstream-satellite',
    label: 'Blockstream broadcasts Bitcoin by satellite',
    title: 'Bitcoin comes down from space',
    date: 'August 15, 2017',
    paragraphs: [
      'Blockstream began broadcasting Bitcoin blocks by satellite. With a dish and a receiver, someone in the coverage area could receive the blocks and verify them without a local internet connection. Sending a payment to the network still needed a way to send data out.',
    ],
    sources: [['Adam Back’s Blockstream Satellite launch announcement', 'https://blog.blockstream.com/en-announcing-blockstream-satellite/']],
  },
  {
    id: 'calvin-ayre-coingeek',
    label: 'Calvin Ayre buys CoinGeek',
    title: 'After the Bodog case, Calvin Ayre buys a Bitcoin news site',
    date: 'August 21, 2017',
    paragraphs: [
      'U.S. prosecutors unsealed an indictment against Bodog founder Calvin Ayre in 2012. While Ayre was living in Antigua, his lawyers negotiated a deal. In July 2017 he pleaded guilty to one misdemeanor and received a fine and a year of unsupervised probation.',
      'The next month, Ayre’s media company announced that it had bought CoinGeek. His involvement in Bitcoin predated the deal. The English High Court later placed him among the people supporting Craig Wright’s 2016 public attempt to prove he was Satoshi. CoinGeek went on to back Bitcoin SV in the split of 2018.',
    ],
    sources: [
      ['The U.S. indictment announcement', 'https://www.justice.gov/archive/usao/md/news/2012/BodogandFourCanadiansIndictedforConductingInternetGamblingBusinessGeneratingover100Million.html'],
      ['Ayre’s counsel on the resolution', 'https://www.cozen.com/news-resources/news/2017/bodog-black-friday-cases-winding-down-with-a-whimper'],
      ['The August 2017 acquisition announcement', 'https://calvinayre.com/2017/08/21/bitcoin/calvinayre-com-acquires-coingeek-com'],
      ['The High Court on Wright’s 2016 attempt, paragraph 886', 'https://www.judiciary.uk/wp-content/uploads/2024/05/COPA-v-Wright-Judgment.pdf'],
    ],
  },
  {
    id: 'segwit-activates',
    label: 'SegWit activates',
    title: 'One half of the compromise goes live',
    date: 'August 24, 2017',
    paragraphs: [
      'Bitcoin nodes running the upgrade began enforcing SegWit at block 481,824. The change counted signature data differently and fixed a way that signed transactions could have their identifiers changed. That helped make payment channels practical.',
      'Bitcoin Cash had already split off with a larger limit for ordinary blocks. One network was making it easier to keep repeated payments off the shared ledger. The other was trying to make more room for recording payments directly.',
    ],
    sources: [
      ['Bitcoin Core’s guide and activation height', 'https://bitcoincore.org/en/segwit_wallet_dev/'],
      ['Bitcoin block 481,824', 'https://www.blockchain.com/explorer/blocks/btc/481824'],
    ],
  },
  {
    id: 'genesis-block-opens',
    title: "Inside Genesis Block, Hong Kong’s Bitcoin meeting place",
    date: 'October 4, 2017',
    paragraphs: [
      "Two months after the address showed up in a block, Wincent Hung showed reporters the newly opened Genesis Block space. It offered a place for meetups, coworking and face-to-face trading. A mining operation had left an address on a ledger. People could now walk through the door.",
    ],
    related: [["The address in an early Bitcoin Cash block", "genesis-block-bch"]],
    sources: [
      ["Wincent Hung’s tour of the space, with photographs", "https://news.bitcoin.com/an-inside-look-at-genesis-block-hong-kongs-new-cryptocurrency-working-space/"],
      ["Hung on accepting Bitcoin from hostel guests", "https://www.fungfoundation.org/event/fung-scholars-online-sharing-introduction-to-blockchain-technology-by-wincent-hung/"],
    ],
  },
  {
    id: 'inside-abc',
    label: 'Inside Bitcoin ABC',
    title: 'Shammah Chancellor joins Bitcoin ABC',
    date: 'October 2017 – March 2018',
    paragraphs: [
      'Shammah Chancellor joined Bitcoin ABC around October 2017. He already knew Amaury Séchet from the D programming language community and saw him as a mentor. He remembers fixing a few bugs in Séchet’s compiler, whose scheduler could set one piece of work aside and pick up another.',
      'Chancellor came from Cloudflare. By December, he was setting up automated builds. By March he was handling official Bitcoin ABC releases.',
      'Chancellor recalls that an anonymous miner funded his work through a private fellowship. He sent email updates about once a week and says he was free to decide what to work on.',
    ],
    sources: [
      ['Shammah’s October 4 seeder fix', 'https://github.com/Bitcoin-ABC/bitcoin-abc/commit/5223ee075e1b8b1abd2b821228e28e412befa2bd'],
      ['Shammah’s December 2017 build work', 'https://github.com/Bitcoin-ABC/bitcoin-abc/commit/675f0dca640a05e64ec4069cf13753b83c4cbc2e'],
      ['Watch Séchet present his D compiler at DConf 2014', 'https://www.youtube.com/watch?v=TMZzhjC9B3A'],
      ['Shammah’s account and March 15 letter', 'https://web.archive.org/web/20210512023648/https://shablag.com/article/the-future-of-bitcoin-cash/'],
    ],
  },
  {
    id: 'segwit2x',
    label: 'SegWit2x called off',
    title: 'The second half of the deal falls apart',
    date: 'November 8, 2017',
    paragraphs: [
      'SegWit2x paired the SegWit upgrade with a later increase to two megabytes. After SegWit activated, Mike Belshe, Jihan Wu, Jeff Garzik and three other signers suspended the planned increase. They said they had failed to build enough agreement to change the rules without risking another split.',
      'Roger Ver had agreed to hand over 1,000 BTC in exchange for 1,000 coins on the proposed new chain. Litecoin’s Charlie Lee, Ben Davenport, Alex Morcos and Tuur Demeester each took the other side for 250. The trade depended on the new chain reaching a minimum number of blocks. When the plan was suspended, the trade fell through.',
    ],
    sources: [
      ['The organizers’ November 8 message, preserved on BitcoinTalk', 'https://bitcointalk.org/index.php?topic=2376285.0'],
      ['Bitcoin Core’s response to the SegWit2x proposal', 'https://bitcoincore.org/en/2017/08/18/btc1-misleading-statements/'],
      ['Charlie Lee’s October announcement and terms, preserved by ForkLog', 'https://forklog.com/news/charli-li-i-rodzher-ver-soglasovali-usloviya-spora-o-hardforke-segwit2x'],
      ['Ver and Lee explain why the trade fell through', 'https://www.straitstimes.com/uncategorized/bitcoin-jesus-praises-new-coin-as-us7m-wager-falls-through'],
    ],
  },
  {
    id: 'ver-backs-bitcoin-cash',
    label: 'Roger Ver backs BCH',
    title: 'The next night, Roger Ver makes his pitch',
    date: 'November 9, 2017',
    paragraphs: [
      'The day after the SegWit2x announcement, Roger Ver stood up at a Los Angeles Bitcoin meetup and argued that Bitcoin Cash could overtake Bitcoin in commerce. Bigger blocks were still his answer to congested payments. BCH already had a chain people could use.',
      'Bitcoin.com had added BCH support to its wallet before the cancellation. Ver now used his platform to make a public case for spending it.',
    ],
    sources: [
      ['Watch Roger Ver’s November 9 meetup talk', 'https://www.youtube.com/watch?v=MQbYToRKgpM'],
      ['Bitcoin.com’s September 2017 account of BCH wallet support', 'https://news.bitcoin.com/the-history-of-bitcoin-com-an-introduction-to-our-new-company-blog/'],
    ],
  },
  {
    id: 'bch-november-volume',
    label: 'BCH briefly leads trading volume',
    title: 'For a day, more money trades in BCH',
    date: 'November 11, 2017',
    paragraphs: [
      'Days after the SegWit2x suspension, CoinMarketCap’s snapshot showed $5.14 billion of reported Bitcoin Cash trading over 24 hours, against $4.91 billion for Bitcoin. Bitcoin still had the larger market value. How much changed hands and what all the coins were worth told different stories.',
    ],
    sources: [
      ['CoinMarketCap’s November 11 snapshot', 'https://coinmarketcap.com/historical/20171111/'],
    ],
  },
  {
    id: 'fixing-the-block-clock',
    label: 'Fixing the block clock',
    title: 'Bitcoin Cash changes its mining rules after blocks come in bursts',
    date: 'November 13, 2017',
    paragraphs: [
      'Bitcoin Cash’s emergency rule had helped the chain survive with a small share of Bitcoin’s mining power. It also made block production swing between bursts and long waits. Neil Booth, Tom Harding and Amaury Séchet each proposed a replacement.',
      'Some participants wanted to keep the emergency rule or return to Bitcoin’s original system. Chancellor recalls opponents warning that a new algorithm would be disastrous. Bitprim and nChain tested the new proposals separately and recommended the same choice. Bitcoin ABC shipped Séchet’s algorithm for the November 13 upgrade. What began as an argument about block size had become a question of which rules would make a payment arrive predictably.',
    ],
    sources: [
      ['Bitcoin ABC’s comparison and November 13 activation plan', 'https://www.bitcoinabc.org/2017-11-01-DAA/'],
      ['Chancellor’s account of the difficulty-adjustment dispute', 'https://web.archive.org/web/20210512023648/https://shablag.com/article/the-future-of-bitcoin-cash/'],
    ],
  },
  {
    id: "steam-drops-bitcoin",
    title: "Steam drops Bitcoin after fees rise and quotes expire",
    date: "December 6, 2017",
    paragraphs: [
      "Valve said customers had paid fees close to $20 in the previous week, compared with about 20 cents when Steam added Bitcoin. When a payment took too long, the exchange rate could move before the store credited the purchase. A refund or a second payment to make up the difference brought another fee.",
      "Bitcoin was worth more in dollars than when Steam added it. The payment option had become worse for someone who just wanted to buy a game.",
    ],
    sources: [
      ["Valve’s announcement ending Bitcoin payments on Steam", "https://steamcommunity.com/games/593110/announcements/detail/1464096684955433613"],
    ],
  },
  {
    id: 'coinex-bch-markets',
    title: "ViaBTC’s founder builds a market with Bitcoin Cash at its center",
    date: 'December 2017',
    paragraphs: [
      "Haipo Yang, the founder of mining pool ViaBTC, launched CoinEx in December. The exchange made Bitcoin Cash its base trading currency at launch. A trader could exchange bitcoin, ether or litecoin for BCH without going through a dollar balance.",
      "ViaBTC had helped give the new chain its first blocks. CoinEx was an attempt to give the new currency somewhere to trade.",
    ],
    sources: [
      ["Yang’s account of starting ViaBTC and CoinEx", "https://fintecbuzz.com/interview-with-co-founder-and-ceo-coinex-haipo-yang/"],
      ["December reporting on the launch and the planned BCH markets", "https://news.bitcoin.com/viabtc-announce-new-cryptocurrency-exchange-with-bitcoin-cash-as-base-currency/"],
    ],
  },
  {
    id: 'coinbase-lists-bitcoin-cash',
    label: 'Coinbase halts its BCH launch',
    title: 'Coinbase lists BCH. The market lasts 160 seconds.',
    date: 'December 19–20, 2017',
    paragraphs: [
      'At 5:20 p.m. California time on December 19, Coinbase’s GDAX exchange opened its BCH–USD market. BCH traded as high as $9,500 there. Coinbase halted matching after two minutes and 40 seconds. It said heavy buying had eaten through the available sell orders on that market.',
      'Coinbase reported $15.5 million in BCH–USD trades in that window. Its BTC–USD market could have traded at most $11.5 million over the full three minutes, based on each minute’s high price multiplied by its volume. BCH briefly led that exchange by dollars traded. Bitcoin was still selling for roughly $16,000 per coin there.',
      'Coinbase reopened BCH–USD trading the next morning at 11 a.m. California time. The first minute with trades in its published data opened at $4,329.51 and closed at $3,699.99. The other BCH trading pairs had never opened for matching on launch night.',
    ],
    sources: [
      ['Coinbase’s launch times, volume and reason for the halt', 'https://www.coinbase.com/en-gb/blog/bitcoin-cash-launch-retrospective'],
      ['Coinbase’s original BCH–USD price candles', 'https://api.exchange.coinbase.com/products/BCH-USD/candles?start=2017-12-20T01%3A20%3A00Z&end=2017-12-20T01%3A22%3A59Z&granularity=60'],
      ['Coinbase’s BTC–USD candles over the same minutes', 'https://api.exchange.coinbase.com/products/BTC-USD/candles?start=2017-12-20T01%3A20%3A00Z&end=2017-12-20T01%3A22%3A59Z&granularity=60'],
      ['Coinbase’s BCH–USD candles when trading reopened', 'https://api.exchange.coinbase.com/products/BCH-USD/candles?start=2017-12-20T18%3A59%3A00Z&end=2017-12-20T19%3A05%3A00Z&granularity=60'],
    ],
  },
  {
    id: 'cashaddr',
    label: 'CashAddr',
    title: 'Bitcoin Cash gets its own address format',
    date: 'January 14, 2018',
    paragraphs: [
      'Bitcoin Cash and Bitcoin addresses looked alike, making it easy to copy an address from the wrong network. Bitcoin ABC shipped CashAddr with a bitcoincash: prefix. The way wallets wrote an address changed. The rules that made a payment valid stayed the same, so the change required no hard fork.',
      'Even an address format became a fight over who could change Bitcoin Cash. Chancellor later described an organized campaign against it that he believed was made to look like grassroots opposition.',
    ],
    sources: [
      ['Bitcoin ABC’s CashAddr release announcement', 'https://www.bitcoinabc.org/cashaddr/'],
      ['Chancellor’s account of the CashAddr campaign', 'https://web.archive.org/web/20210512023648/https://shablag.com/article/the-future-of-bitcoin-cash/'],
    ],
  },
  {
    id: 'bitconnect-shutdown',
    label: 'The BitConnect collapse',
    title: 'BitConnect shuts its lending program',
    date: 'January 16, 2018',
    paragraphs: [
      'BitConnect invited people to buy its coin with bitcoin and lend it back to the platform. It said a trading bot could earn unusually high returns. Texas had ordered it to stop selling the investments earlier that month. On January 16 it shut the lending program and credited customers in its own coin.',
      'Federal prosecutors later put the fall from the coin’s early-January peak through the aftermath of the shutdown at about 98 percent. People had handed over bitcoin they could use elsewhere. Their account now showed coins whose value depended heavily on people still wanting to buy into the program.',
    ],
    sources: [
      ['Texas State Securities Board’s January order announcement', 'https://ssb.texas.gov/news-publications/4-billion-crypto-promoter-ordered-halt-fraudulent-sales'],
      ['Federal indictment describing the shutdown and price drop, paragraphs 51–53', 'https://www.justice.gov/criminal/media/1236066/dl?inline='],
    ],
  },
  {
    id: "stripe-winds-down-bitcoin",
    title: "Stripe announces the end of Bitcoin checkout",
    date: "January 23, 2018",
    paragraphs: [
      "Stripe said long waits, changing exchange rates, and higher fees made Bitcoin payments fail more often. It reported declining payment revenue from the businesses that still accepted Bitcoin on Stripe. The company set April 23 as the last day it would process those payments.",
      "Steam was one checkout. Stripe was a way for many businesses to offer one. The decision shows how the loss of a payment option can spread when stores rely on the same processor.",
    ],
    sources: [
      ["Tom Karlo explains Stripe’s decision and gives the April cutoff", "https://stripe.com/blog/ending-bitcoin-support"],
    ],
  },
  {
    id: 'jason-cox-joins-abc',
    label: 'Jason Cox’s work on Bitcoin ABC',
    title: 'Jason Cox helps get Bitcoin Cash’s new script instructions ready',
    date: 'February–March 2018',
    paragraphs: [
      'Jason B. Cox had already contributed developer documentation in November 2017. Shammah Chancellor remembers him taking on more around February 2018. On March 16–17, the public review log shows Cox reviewing and requesting changes to tests for the new script instructions.',
      'Cox came from LinkedIn. Chancellor recalls that he, Cox and Séchet all gave up well-paid engineering jobs to make Bitcoin Cash work. They joined a community that had spent years arguing over whether Bitcoin Core developers employed by Blockstream would put their employer’s interests first. That distrust followed the people working on Bitcoin Cash. The new chain still needed engineers, and who paid them was already a loaded question.',
    ],
    sources: [
      ['Cox’s November 2017 developer notes change', 'https://github.com/Bitcoin-ABC/bitcoin-abc/commit/e2fbf9721cc4b15b5764c11774c93d59a0702eb1'],
      ['Cox’s March 16–17 review of the opcode tests', 'https://reviews.bitcoinabc.org/D1202'],
    ],
  },
  {
    id: 'a-letter-before-the-upgrade',
    label: 'The March 2018 letter',
    title: 'The argument over who would do the work',
    date: 'March 15, 2018',
    paragraphs: [
      'Andrew Stone proposed OP_GROUP so Bitcoin Cash could track tokens alongside its own coins. Chancellor describes a push to put it in the May release and says some developers refused to agree on a specification unless it included BIP135, a way to let miners signal which rule changes they backed. In his account, the OP_GROUP dispute brought teams close to a split before the upgrade had even shipped.',
      'In his March 15 letter to the other teams, he called for a written specification, review across teams and tested releases well before activation. That was the part nobody could settle in a comment thread. Someone still had to make the software ready to run.',
    ],
    sources: [
      ['Shammah’s account and March 15 letter, published April 2019', 'https://web.archive.org/web/20210512023648/https://shablag.com/article/the-future-of-bitcoin-cash/'],
      ['Andrew Stone’s OP_GROUP token proposal', 'https://github.com/BitcoinUnlimited/BUIP/blob/master/077.md'],
      ['BIP135’s miner-signaling proposal', 'https://github.com/bitcoin/bips/blob/master/bip-0135.mediawiki'],
      ['Chancellor’s first-hand account of the near-split', 'https://web.archive.org/web/20210512024647/https://shablag.com/article/every-new-beginning/'],
      ['Bitcoin ABC’s December 2017 development plan', 'https://www.bitcoinabc.org/2017-12-01-dev-plan/'],
      ['Bitcoin ABC’s May 2018 upgrade notice', 'https://www.bitcoinabc.org/may15hardfork/'],
    ],
  },
  {
    id: 'lightning-mainnet-beta',
    label: 'Lightning mainnet beta',
    title: 'Try the payment-channel idea with real money',
    date: 'March 15, 2018',
    paragraphs: [
      'Lightning Labs published the first version of its lnd software that could run on Bitcoin’s live network. People could open a channel, make multiple payments through it, and settle on Bitcoin later. This early release was for developers and technical users.',
      'It was one answer to the capacity fight: move repeated payments off the ledger. Bitcoin Cash was pursuing a different answer in parallel, making more of those payments fit on the ledger itself.',
    ],
    sources: [
      ['Lightning Labs’ mainnet beta announcement', 'https://lightning.engineering/posts/2018-03-15-lnd-beta/'],
    ],
  },
  {
    id: 'satoshis-vision-tokyo',
    label: 'Satoshi’s Vision in Tokyo',
    title: 'Tokyo puts the Bitcoin Cash roadmap on stage',
    date: 'March 23–25, 2018',
    paragraphs: [
      'Bitcoin Unlimited brought Bitcoin Cash’s rival development teams to Tokyo. Antony Zegers explained how the order of transactions inside a block affects the work a node can do. Amaury Séchet presented a future for Bitcoin Cash, Andrew Stone spoke about light wallets, and Josh Ellithorpe described integrating BCH at Coinbase.',
      'These were problems the new chain had to solve to be useful. Could a phone hold it? Could a business accept it? Could the network handle many more payments? The order of transactions would become one of the rules the teams fought over that November.',
    ],
    related: [
      ['Follow the dispute over transaction order', 'the-order-of-payments'],
    ],
    sources: [
      ['Original Tokyo program and recordings', 'https://satoshisvisionconference.com/previous/tokyo2018/'],
      ['Antony Zegers on transaction order', 'https://www.youtube.com/watch?v=j9vlTmhyeUo'],
      ['Amaury Séchet’s future vision for Bitcoin Cash', 'https://www.youtube.com/watch?v=B-Xw3L2M5qU'],
      ['Josh Ellithorpe on integrating Bitcoin Cash at Coinbase', 'https://www.youtube.com/watch?v=DUWz8pIPRWw'],
    ],
  },
  {
    id: 'may-2018-opcodes',
    label: 'May 2018 restores nine script instructions',
    title: 'Bitcoin Cash raises blocks to 32 MB and restores nine script instructions',
    date: 'May 15, 2018',
    paragraphs: [
      'An opcode is one instruction in a program that can set conditions on spending a coin. The May upgrade restored nine operations. OP_CAT and OP_SPLIT joined and split data. OP_AND, OP_OR and OP_XOR compared individual bits. OP_DIV and OP_MOD calculated a quotient and remainder. OP_NUM2BIN and OP_BIN2NUM converted between numbers and byte sequences.',
      'The block limit rose from 8 MB to 32 MB. The recommended relay limit for OP_RETURN, which lets a transaction carry data in an unspendable output, rose to 223 bytes. Andrew Stone’s OP_GROUP token proposal and the BIP135 voting proposal stayed out of the upgrade.',
    ],
    sources: [
      ['Bitcoin ABC’s May 15 announcement', 'https://www.bitcoinabc.org/may15hardfork/'],
      ['The original specification for all nine operations', 'https://github.com/bitcoincashorg/bitcoincash.org/blob/master/spec/may-2018-reenabled-opcodes.md'],
      ['The May upgrade’s consensus and relay changes', 'https://www.reference.cash/protocol/forks/hf-20180515'],
    ],
  },
  {
    id: 'the-avalanche-paper',
    label: 'The Avalanche paper',
    title: 'What if agreement could spread like a rumor?',
    date: 'May 16, 2018',
    paragraphs: [
      'A group writing as Team Rocket introduced the Snow family of consensus protocols. Each node repeatedly asks small, randomly chosen groups of peers what they see. Repeated agreement can build confidence that the rest of the network sees the same thing, even when some peers lie or fail.',
      'The paper analyzes the chance of disagreement under its stated assumptions. The Bitcoin ABC team later saw a use for it alongside mining: use proof of work to produce blocks and use polling to help agree when those blocks are final.',
    ],
    sources: [
      ['Snowflake to Avalanche, the original paper', 'https://e.cash/avalanche.pdf'],
      ['The expanded paper and its analysis', 'https://arxiv.org/abs/1906.08936'],
      ['Bitcoin ABC’s account of adopting Avalanche', 'https://www.bitcoinabc.org/2022-05-02-avalanche-development-update/'],
    ],
  },
  {
    id: 'coingeek-hong-kong',
    label: 'CoinGeek in Hong Kong',
    title: 'CoinGeek pitches Bitcoin Cash to merchants',
    date: 'May 18, 2018',
    paragraphs: [
      'At CoinGeek’s first conference in Hong Kong, Jihan Wu, Amaury Séchet, Craig Wright and others presented Bitcoin Cash as the basis for online commerce. CoinGeek’s later conferences would champion Bitcoin SV, but the pitch in Hong Kong was for BCH.',
    ],
    sources: [
      ['CoinGeek’s conference archive and talks', 'https://coingeekconference.com/en/past-conferences/hong-kong-may-2018'],
    ],
  },
  {
    id: 'bch-funding-hong-kong',
    label: 'The Hong Kong funding meeting',
    title: 'BCH miners ask who will pay the developers',
    date: 'May 19, 2018',
    paragraphs: [
      'The day after the conference, mining pools, business leaders and developers met separately. The attendees included Bitmain’s Jihan Wu, Bitcoin ABC’s Amaury Séchet and Electron Cash’s Jonald Fyookball. They discussed using 1 to 5 percent of mining rewards to fund development and having miners vote on proposals. The meeting ended without agreed terms.',
      'Every company using BCH benefited from someone maintaining it. None had a particular reason to volunteer to pay the whole bill. The proposed funding rule put a harder question on the table. If the network sets aside money for engineering, who gets to decide where it goes?',
    ],
    related: [
      ['See how the funding fight returned in 2020', 'may-2020-funding-vote'],
    ],
    sources: [
      ['A contemporary report with an account from a Bitcoin.com participant', 'https://news.bitcoin.com/bch-miners-discuss-funding-development-with-a-fraction-of-block-rewards/'],
    ],
  },
  {
    id: 'the-order-of-payments',
    label: 'The order of payments',
    title: 'What if a bigger block is still slow to check?',
    date: 'June through September 2018',
    paragraphs: [
      'Joannes Vermorel, Amaury Séchet, Shammah Chancellor and Tomas van der Wansem proposed a common way to sort the transactions in a block. Shammah explained how a predictable order could help share the work of checking blocks across more cores and eventually more machines.',
      'Agreeing to make blocks bigger had been the easy part. The people who had fought for it now had to agree which rules to change and which risks were worth taking.',
    ],
    sources: [
      ['Canonical Transaction Ordering paper', 'https://blog.vermorel.com/pdf/canonical-tx-ordering-2018-06-12.pdf'],
      ['Shammah Chancellor on sharding Bitcoin Cash', 'https://www.bitcoinabc.org/2018-09-06-sharding-bitcoin-cash/'],
    ],
  },
  {
    id: 'the-bu-compromise',
    label: 'Unlimited proposes a bridge',
    title: 'Can one release accommodate both camps?',
    date: 'August 2018',
    paragraphs: [
      'Bitcoin Unlimited’s Andrew Stone proposed putting changes from both camps into its software, with settings that let operators choose some of the rules to enforce. Bitcoin ABC and the Bitcoin SV team planned to enforce different rules in November. Bitcoin SV’s release advertised 128 MB blocks and restored four instructions for spending programs. OP_MUL multiplied numbers, OP_INVERT flipped bits, and OP_LSHIFT and OP_RSHIFT moved bits to the left or right.',
      'Running a node gives you control over which payments your own software accepts. That matters when an exchange credits a deposit or a shop hands over goods. A hobby node has that same choice for itself. Making both sets of rules available still left the engineering bill with whoever wrote, tested and maintained them, and the cost of a split with the people trying to pay each other.',
    ],
    sources: [
      ['Bitcoin Unlimited’s November strategy, BUIP 98', 'https://github.com/BitcoinUnlimited/BUIP/blob/master/098.md'],
      ['nChain’s Bitcoin SV 0.1 release announcement', 'https://www.prnewswire.com/news-releases/bitcoin-sv-version-0-1-goes-live-300732700.html'],
      ['Bitcoin ABC’s November release notes', 'https://www.bitcoinabc.org/doc/release-notes/release-notes-0.18.0.html'],
    ],
  },
  {
    id: 'bch-bangkok-meeting',
    label: 'The Bangkok meeting',
    title: 'The Bitcoin Cash camps leave Bangkok without a deal',
    date: 'Late August 2018',
    paragraphs: [
      'CoinGeek called miners to Bangkok on August 30 shortly after nChain announced Bitcoin SV. CoinGeek argued miners should decide how much block space Bitcoin Cash would offer. Bitcoin ABC had already published its own November upgrade, which changed transaction order and added an instruction for checking signatures on outside data.',
      'Roger Ver, who attended the summit, described a disagreement over when to raise the block limit. Decrypt reported that Craig Wright walked out. A Bitcoin Unlimited participant later described two days of meetings where the miners heard the options. No shared November rule set emerged. The split was still weeks away, but the teams were already asking the same miners to choose between different rules.',
    ],
    related: [
      ['See the November Bitcoin Cash split', 'bitcoin-sv'],
    ],
    sources: [
      ['CoinGeek’s invitation to the August 30 miners’ meeting', 'https://www.prnewswire.com/news-releases/coingeek-sponsored-satoshi-vision-miners-choice-meeting-in-bangkok-aug-30th-885780956.html'],
      ['Bitcoin ABC’s published November upgrade', 'https://www.bitcoinabc.org/2018-08-20-announcing-bitcoin-abc-0-18-0/'],
      ['Bitcoin Unlimited’s post-meeting discussion', 'https://bitco.in/forum/threads/buip098-passed-bitcoin-unlimited%E2%80%99s-strategy-for-the-november-2018-hard-fork.22380/page-2'],
      ['Decrypt’s contemporaneous report and interviews', 'https://decrypt.co/3137'],
    ],
  },
  {
    id: 'uniswap-launch',
    label: 'Uniswap opens',
    title: 'Hayden Adams puts an exchange inside Ethereum',
    date: 'November 2, 2018',
    paragraphs: [
      'Uniswap let people trade one token for another by drawing on a shared pool. People who supplied the pool could collect part of the trading fees. A program worked out the price from what the pool held.',
      'At launch, Adams recalls, a single provider put in about $30,000 across three tokens. That was enough for people to try trades of about $100.',
    ],
    sources: [
      ['Hayden Adams on the launch and the first deposits', 'https://blog.uniswap.org/uniswap-history'],
      ['The Uniswap V1 contracts', 'https://github.com/Uniswap/v1-contracts'],
    ],
  },
  {
    id: 'bitcoin-sv',
    label: 'Bitcoin SV',
    title: 'The big-block camp splits',
    date: 'November 15, 2018',
    paragraphs: [
      'Bitcoin ABC adopted a common transaction order called CTOR and added OP_CHECKDATASIG and OP_CHECKDATASIGVERIFY so spending programs could check a signature on outside data. It also required a minimum transaction length and tightened the rules for spending scripts. Bitcoin SV took a different set of rules, including the four instructions nChain had restored.',
      'As soon as a block used a new instruction the other software rejected, the two sides could disagree on that block. More mining power could replace recent blocks only with a history that a node’s own rules allowed. Payments from replaced blocks could return to the queue if they were still valid. That is separate from replay across the two chains, where a payment could be accepted on both if the coins it spent and the rules it needed still matched.',
      'Craig Wright publicly said the competition would continue. Calvin Ayre’s CoinGeek mined on SV while other pools mined on ABC. On November 20, ABC introduced rolling checkpoints to limit how far an otherwise valid replacement history could reach back. The exchanges that kept the BCH symbol on the ABC chain listed SV separately as BSV.',
      'The Ship of Theseus question came back inside Bitcoin Cash. Both chains had the same past. Each camp believed it was carrying something essential forward. The software decided which blocks a node could accept. People, merchants, and exchanges decided which chain they meant when they said Bitcoin Cash.',
    ],
    sources: [
      ['Bitcoin ABC’s November upgrade', 'https://www.bitcoinabc.org/2018-08-20-announcing-bitcoin-abc-0-18-0/'],
      ['The November consensus specification', 'https://upgradespecs.bitcoincashnode.org/2018-nov-upgrade/'],
      ['Craig Wright’s remarks during the mining fight', 'https://www.coindesk.com/markets/2018/11/21/bitcoin-cash-is-now-two-blockchains-that-might-not-change-anytime-soon'],
      ['Bitcoin ABC 0.18.5 introduces rolling checkpoints', 'https://www.bitcoinabc.org/2018-11-20-bitcoin-abc-0-18-5/'],
      ['ABC’s code for reconsidering transactions after replacing blocks', 'https://github.com/Bitcoin-ABC/bitcoin-abc/blob/v0.18.5/src/validation.cpp#L2673-L2675'],
      ['BitGo’s notice on the potential for cross-chain replay', 'https://www.bitgo.com/resources/blog/bitgo-bch-hard-fork-updates/'],
      ['BTC.com mining and wallet announcement', 'https://medium.com/btc-com/bitcoin-cash-bch-november-hard-fork-98bf394431ec'],
      ['CoinGeek’s decision to continue with BSV', 'https://www.prnewswire.com/news-releases/original-bitcoin-is-reborn-with-bitcoin-sv-bsv-bch-hash-war-ends-880117132.html'],
    ],
  },
  {
    id: 'the-antitrust-suit',
    label: 'The Florida lawsuit',
    title: 'A fork lands in federal court',
    date: 'December 6, 2018 – April 7, 2021',
    paragraphs: [
      'United American Corp., which described itself as operating mining facilities in Québec, sued after the Bitcoin Cash split. It accused miners, exchanges and developers of working together to take control of the network. The original complaint named Shammah Chancellor, Jason B. Cox and Amaury Séchet and sought to stop the developers from implementing checkpoints after the split.',
      'The court dismissed Séchet without prejudice in 2020. In 2021 it dismissed the amended complaint and entered judgment for the remaining defendants, including Chancellor and Cox. A decision about which blocks software should accept had become a question argued in federal court.',
    ],
    sources: [
      ['The original December 2018 complaint', 'https://coingeek.com/wp-content/uploads/2018/12/united-american-corp-lawsuit.pdf'],
      ['United American’s 2018 report on its businesses', 'https://www.globenewswire.com/news-release/2019/04/03/1796289/0/en/unitedcorp-releases-fiscal-year-2018-financial-results-and-operational-highlights.html'],
      ['The federal docket and final judgment entry', 'https://dockets.justia.com/docket/florida/flsdce/1%3A2018cv25106/540141'],
      ['The court’s order dismissing the amended complaint', 'https://caselaw.findlaw.com/court/us-dis-crt-sd-flo/2126011.html'],
    ],
  },
  {
    id: 'chancellor-leaves-abc',
    label: 'Chancellor steps down from ABC',
    title: 'Shammah Chancellor steps down as a Bitcoin ABC maintainer',
    date: 'December 2018',
    paragraphs: [
      'Chancellor stepped down after working on Bitcoin ABC’s builds and releases through the first year of Bitcoin Cash. He later published his own account of leaving the project.',
    ],
    sources: [
      ['Chancellor’s account of leaving ABC', 'https://web.archive.org/web/20210512024647/https://shablag.com/article/every-new-beginning/'],
    ],
  },
  {
    id: 'future-of-bitcoin-meeting',
    label: 'The Future of Bitcoin calls',
    title: 'After the split, the teams still had to talk',
    date: 'February 14, 2019',
    paragraphs: [
      'David R. Allen hosted a Bitcoin Cash development call published by The Future of Bitcoin. Jason B. Cox, Amaury Séchet and Antony Zegers attended for Bitcoin ABC, alongside Andrea Suisani of Bitcoin Unlimited, Matias Garcia of BitPay and independent developer Mark Lundeberg.',
      'The agenda got down to what was ready for May, what would have to wait and who could provide the test network. Even after the split, getting a release out took work across project lines.',
    ],
    sources: [
      ['The Future of Bitcoin recording, participants and agenda', 'https://www.youtube.com/watch?v=D_JSri8qcNg'],
    ],
  },
  {
    id: 'onecoin-charges',
    label: 'The OneCoin charges',
    title: 'OneCoin buyers had a balance they could not verify',
    date: 'March 8, 2019',
    paragraphs: [
      'U.S. prosecutors unsealed charges against leaders of OneCoin. They said the company sold training packages tied to its coin and paid members to recruit more buyers. They also said OneCoin had no public, verifiable ledger and that its operators set the price themselves.',
      'A dashboard could show someone how many coins they supposedly had and how much they were supposedly worth. The people who sold the numbers were also the people telling buyers what the numbers meant.',
    ],
    sources: [
      ['U.S. Attorney’s March 8 announcement setting out the allegations', 'https://www.justice.gov/usao-sdny/pr/manhattan-us-attorney-announces-charges-against-leaders-onecoin-multibillion-dollar'],
    ],
  },
  {
    id: 'tether-new-york-investigation',
    label: 'New York investigates Tether',
    title: 'The dollar promise reaches court',
    date: 'April 25, 2019',
    paragraphs: [
      'New York’s attorney general announced a court order during its investigation of Bitfinex and Tether. The office said Bitfinex could no longer access about $850 million it had placed with a payment processor and had drawn on Tether’s reserves. The investigation concerned the companies’ statements and the movement of funds between them.',
    ],
    sources: [
      ['New York’s court-order announcement', 'https://ag.ny.gov/press-release/2019/attorney-general-james-announces-court-order-against-crypto-currency-company'],
    ],
  },
  {
    id: 'may-2019-schnorr',
    label: 'May 2019 brings Schnorr signatures',
    title: 'Bitcoin Cash gains Schnorr signatures, then an attack stalls payments',
    date: 'May 15, 2019',
    paragraphs: [
      'The upgrade added Schnorr signatures, a different way to check that a particular key authorized a payment or signed a message. It changed four existing instructions: OP_CHECKSIG, OP_CHECKSIGVERIFY, OP_CHECKDATASIG and OP_CHECKDATASIGVERIFY. The upgrade also reopened a way to recover certain BCH sent to Bitcoin SegWit addresses.',
      'On upgrade day someone exploited a bug in Bitcoin ABC. Affected miners could still produce blocks, but those blocks could not carry normal payments until operators ran a fix. ABC’s postmortem says regular payments went unconfirmed for about two hours. It gives no identity for the attacker.',
    ],
    sources: [
      ['The May 2019 upgrade specification', 'https://github.com/bitcoincashorg/bitcoincash.org/blob/master/spec/2019-05-15-upgrade.md'],
      ['Bitcoin ABC’s upgrade-day incident report', 'https://www.bitcoinabc.org/2019-05-28-incident-report/'],
    ],
  },
  {
    id: 'tornado-cash-launch',
    label: 'Tornado Cash opens a privacy pool',
    title: 'Tornado Cash tries to keep public payments from telling your whole story',
    date: 'Around August 2019',
    paragraphs: [
      'Ethereum’s public ledger makes it easy to follow the money from one address to the next. Alexey Pertsev, Roman Semenov and Roman Storm built Tornado Cash to make it harder to tell which deposit funded which withdrawal. A shared pool let someone prove they had a right to withdraw without revealing their particular deposit.',
      'The same privacy could help a person who wanted to keep their financial activity to themselves or someone trying to hide stolen funds. The dispute over those uses would move from the software to the courts.',
    ],
    sources: [
      ['The founders’ Tornado Cash paper', 'https://berkeley-defi.github.io/assets/material/Tornado%20Cash%20Whitepaper.pdf'],
      ['Federal indictment dating the first public pool', 'https://www.justice.gov/d9/2023-08/u.s._v._storm_and_semenov_indictment.pdf'],
    ],
  },
  {
    id: "bitcoin-cash-city",
    title: "Townsville tries paying with Bitcoin Cash",
    date: "September 4–5, 2019",
    paragraphs: [
      "Bitcoin Cash City brought developers and businesses to Townsville, Australia. Some local merchants already took Bitcoin Cash. For visitors, the experiment extended from a conference to ordinary purchases such as a meal.",
      "Getting merchants in the same town to accept the same money gave people a reason to carry it. The harder test was whether buyers and shops would keep using it after the event.",
    ],
    sources: [
      ["WIPO case record confirms the conference and its setting", "https://www.wipo.int/amc/en/domains/decisions/pdf/2022/d2022-3446.pdf"],
      ["Bitcoin Cash City’s own recordings of local businesses", "https://www.youtube.com/channel/UCITfFRIHm4RD2xv_RB378IQ"],
    ],
  },
  {
    id: 'november-2019-schnorr',
    label: 'November 2019 extends Schnorr to joint spending',
    title: 'Bitcoin Cash lets wallets use Schnorr when several people must sign',
    date: 'November 15, 2019',
    paragraphs: [
      'The November upgrade extended Schnorr support to OP_CHECKMULTISIG and OP_CHECKMULTISIGVERIFY. These instructions let a spending rule require approval from more than one signer. The upgrade also required shorter, standard encodings for values passed into spending programs, closing off some ways a third party could alter a transaction’s ID.',
      'Both changes had been absent from the May release. In the February developer call, the teams recorded that the shorter encoding rule would not be ready by May. David R. Allen hosted the November 7 call where the teams covered the final specification before activation.',
    ],
    sources: [
      ['The November 2019 upgrade specification', 'https://github.com/bitcoincashorg/bitcoincash.org/blob/master/spec/2019-11-15-upgrade.md'],
      ['The February 14 developer call', 'https://www.youtube.com/watch?v=D_JSri8qcNg'],
      ['The November 7 developer call', 'https://www.youtube.com/watch?v=7RX6iDw2x1E'],
    ],
  },
  {
    id: 'helix-charges',
    label: 'U.S. announces the Helix arrest',
    title: 'U.S. authorities arrest Larry Harmon over the Helix mixer',
    date: 'February 13, 2020',
    paragraphs: [
      'Federal prosecutors announced the arrest of Larry Dean Harmon in Ohio. They accused him of running Helix, a paid service that mixed bitcoin and advertised a way for customers to hide their payment trail. Prosecutors said the service was linked to darknet marketplaces including AlphaBay.',
    ],
    sources: [
      ['The Justice Department announces the arrest and charges', 'https://www.justice.gov/archives/opa/pr/ohio-resident-charged-operating-darknet-based-bitcoin-mixer-which-laundered-over-300-million'],
      ['The Helix indictment', 'https://www.justice.gov/d9/press-releases/attachments/2020/02/13/scan_of_harmon_indictment_0.pdf'],
    ],
  },
  {
    id: 'bank-of-england-treasury-overdraft',
    label: 'Britain’s pandemic overdraft',
    title: 'The Bank of England gives the Treasury more room to borrow directly',
    date: 'April 9, 2020',
    paragraphs: [
      'As the pandemic disrupted markets, Britain’s Treasury and central bank agreed to temporarily extend the government’s existing overdraft. It let the Treasury borrow cash directly from the Bank of England if needed. The Financial Times framed the move as the Bank directly financing extra government spending.',
    ],
    related: [['The British bank bailout headline in Bitcoin’s first block', 'bitcoin-genesis']],
    sources: [
      ['HM Treasury and Bank of England’s joint announcement', 'https://www.bankofengland.co.uk/news/2020/april/hmt-and-boe-announce-temporary-extension-to-ways-and-means-facility'],
      ['The original Financial Times article', 'https://www.ft.com/content/664c575b-0f54-44e5-ab78-2fd30ef213cb'],
    ],
  },
  {
    id: 'fed-pandemic-lending',
    label: 'The Fed’s pandemic lending plan',
    title: 'The Federal Reserve announces up to $2.3 trillion in emergency lending',
    date: 'April 9, 2020',
    paragraphs: [
      'The Federal Reserve laid out programs to support lending to businesses, states and cities during the pandemic. The New York Times compared the plan’s scale with the Fed’s response in 2008. A month later, that headline appeared in a Bitcoin block.',
    ],
    related: [['See the block that carried the headline', 'bitcoin-halving-headline-2020']],
    sources: [
      ['The Federal Reserve’s April 9 announcement', 'https://www.federalreserve.gov/newsevents/pressreleases/monetary20200409a.htm'],
      ['The original New York Times article', 'https://www.nytimes.com/2020/04/09/business/economy/fed-economic-rescue-coronavirus.html'],
    ],
  },
  {
    id: 'bitcoin-halving-headline-2020',
    label: 'A headline at the third halving',
    title: 'F2Pool echoes Bitcoin’s first headline just before the third halving',
    date: 'May 11, 2020',
    quote: 'NYTimes 09/Apr/2020 With $2.3T Injection, Fed’s Plan Far Exceeds 2008 Rescue',
    quoteCredit: 'Text in Bitcoin block 629,999',
    paragraphs: [
      'F2Pool put the April headline in block 629,999 as a tribute to Satoshi’s message in block 0. It was the last block to issue 12.5 new bitcoin. Starting with block 630,000, Bitcoin’s rules cut that amount to 6.25.',
    ],
    related: [
      ['Read about the Fed’s April announcement', 'fed-pandemic-lending'],
      ['See the headline in Bitcoin’s first block', 'bitcoin-genesis'],
    ],
    sources: [
      ['The text recorded in Bitcoin block 629,999', 'https://www.blockchain.com/explorer/blocks/btc/0000000000000000000d656be18bb095db1b23bd797266b0ac3ba720b1962b1e'],
      ['F2Pool’s account of the tribute', 'https://f2pool.io/mining/insights/20200727-2020-bitcoin-mining/'],
    ],
  },
  {
    id: 'may-2020-funding-vote',
    label: 'May 2020 and the funding vote',
    title: 'Bitcoin Cash upgrades its script rules. The funding vote falls short.',
    date: 'May 15, 2020',
    paragraphs: [
      'The May upgrade introduced OP_REVERSEBYTES, which flips the order of the bytes in a piece of data. It also replaced the old method of limiting how many signature checks a transaction could demand. The goal was to count the actual checks a node performs.',
      'Bitcoin ABC also shipped a miner vote on funding development from block rewards. Opponents released Bitcoin Cash Node from ABC’s code with the funding logic removed. The proposal never activated. In November the funding fight returned with a mandatory rule in ABC and an actual chain split.',
    ],
    sources: [
      ['Bitcoin ABC’s release announcement', 'https://www.bitcoinabc.org/2020-02-18-bitcoin-abc-0.21.0/'],
      ['Bitcoin Cash Node’s first release and the funding logic it removed', 'https://docs.bitcoincashnode.org/doc/release-notes/release-notes-0.21.0/'],
      ['The post-activation record for the funding proposal', 'https://reference.cash/protocol/forks/hf-20200515'],
    ],
  },
  {
    id: 'stamp',
    label: 'Stamp',
    title: 'Stamp makes spam cost the sender',
    date: 'May 28, 2020',
    paragraphs: [
      'Spam is cheap to send and expensive for everyone who has to deal with it. Shammah Chancellor and Harry Barber demonstrated Stamp, a Bitcoin Cash wallet that attached a little money to encrypted messages. Two people in a conversation could pass small amounts back and forth. A spammer sending thousands of messages would have to pay for every one.',
      'Hal Finney had proposed reusable digital postage in 2004. Bitcoin made work-backed value transferable without relying on Finney’s server. Stamp used that kind of money as postage. CashWeb’s design lets a receiver check that a payment belongs to a specific message without putting its text on the public ledger. Rapture carries that idea forward.',
    ],
    sources: [
      ['Watch Shammah and Harry demonstrate Stamp', 'https://www.youtube.com/watch?v=PpdfhC_TIQs'],
      ['Hal Finney’s explanation of reusable postage', 'https://fennetic.net/irc/finney.org/~hal/rpow/index.html'],
      ['The CashWeb paper’s proof-of-payment design', 'https://givelotus.github.io/pdfs/cashweb-en.pdf'],
      ['Shammah’s essay on taking back our identities', '/writing/taking-back-our-identities/'],
    ],
  },
  {
    id: 'tether-and-the-2017-rally',
    label: 'Tether and the 2017 rally',
    title: 'Did new Tether push up Bitcoin’s price?',
    date: 'June 15, 2020',
    paragraphs: [
      'John Griffin and Amin Shams published a study of the 2017 rally. They found that Tether flows linked to one large Bitfinex participant often followed Bitcoin price drops and were followed by price increases. They argued the pattern fit a theory in which newly issued Tether was used to buy Bitcoin and push its price up. Tether disputed their interpretation.',
      'The authors also found unusually large Bitcoin outflows from Bitfinex’s reserve wallets near the end of months with high Tether issuance. They suggested that selling Bitcoin for dollars could have helped cover a reserve shortfall. The public data show coins leaving the wallets. Confirming where sale proceeds went would require bank and trading records.',
    ],
    sources: [
      ['Griffin and Shams, Is Bitcoin Really Untethered?', 'https://onlinelibrary.wiley.com/doi/10.1111/jofi.12903'],
      ['Tether’s response to the research', 'https://tether.io/news/tether-response-to-flawed-paper-by-griffin-and-shams/'],
    ],
  },
  {
    id: 'ethereum-rollup-roadmap',
    title: 'Vitalik proposes moving most Ethereum transactions to rollups',
    date: 'October 2, 2020',
    paragraphs: [
      'Ethereum’s earlier plan would have divided transaction processing among several pieces of the network, called shards. With fees rising and rollups already taking shape, Vitalik Buterin proposed having rollups do most of the processing. Ethereum itself would make room to publish the data people need to check those batches.',
    ],
    related: [['Ethereum makes room for cheaper rollup data', 'ethereum-dencun']],
    sources: [['Buterin’s original rollup proposal', 'https://ethereum-magicians.org/t/a-rollup-centric-ethereum-roadmap/4698']],
  },
  {
    id: 'paying-for-maintenance',
    label: 'Who funds the next release?',
    title: 'This time the fight is over the block reward',
    date: 'November 15, 2020',
    paragraphs: [
      'Both sides changed how mining difficulty adjusted. Bitcoin ABC also required miners to direct 8% of the block reward to infrastructure. Bitcoin Cash Node left out the required payment and raised donations through a Flipstarter campaign. A pool running one set of rules could produce a block the other side refused. The network split. Bitcoin Cash Node’s chain kept BCH. Bitcoin Cash ABC continued separately.',
    ],
    sources: [
      ['Bitcoin ABC’s 8% proposal', 'https://www.bitcoinabc.org/2020-08-18-bitcoin-abc-0-22-0/'],
      ['Bitcoin Cash Node’s first funding report', 'https://bitcoincashnode.org/en/newsroom/bchn-financial-report-2020-12-05'],
      ['Watch Amaury Séchet on the future of Bitcoin Cash', 'https://www.youtube.com/watch?v=gp4ErzplzvU'],
    ],
  },
  {
    id: 'nostr-first-description',
    title: "Nostr gives a person the same identity across different apps",
    date: 'November 2020',
    paragraphs: [
      "Fiatjaf published a design in which people sign their own posts and hand them to relays. A person can switch apps and keep the same key. Different relays can carry their posts under the same identity.",
      "Stamp and CashWeb were already exploring portable identity and messaging outside a single service. Stamp attached a payment to an encrypted message. Nostr’s basic protocol left payments out of the posting rules. Later apps could add tips.",
    ],
    related: [["Stamp puts payments to work in messages", "stamp"]],
    sources: [
      ["Nostr’s project repository", "https://github.com/nostr-protocol/nostr"],
      ["November 2020 chronology and the first description", "https://nostr.com/nevent1qqs8wmegquyl93j08dp48c5uretupmdxs8895wsng5nt3yrt05cd25czypm4j48hx9q3yjy6fg57c6ftwguxl4sten4sxzx5yvgpa2tec4agqepy0gj"],
      ["The CashWeb paper", "https://givelotus.github.io/pdfs/cashweb-en.pdf"],
    ],
  },
  {
    id: 'ethereum-beacon-chain',
    title: 'Ethereum starts a proof-of-stake chain alongside mining',
    date: 'December 1, 2020',
    paragraphs: [
      'The Beacon Chain began organizing validators that locked up ether. The existing Ethereum network still relied on miners for everyday transactions and contracts. The two ran side by side until the Merge brought the existing ledger under the staking system.',
    ],
    related: [['Ethereum switches its existing ledger to staking', 'ethereum-merge']],
    sources: [['Ethereum’s record of the Beacon Chain launch', 'https://ethereum.org/roadmap/beacon-chain/']],
  },
  {
    id: 'tesla-bitcoin',
    label: 'Tesla buys bitcoin',
    title: 'Tesla puts $1.5 billion of company money into bitcoin',
    date: 'February 8, 2021',
    paragraphs: [
      'Elon Musk’s Tesla told investors it had bought $1.5 billion of bitcoin and expected to try accepting it for cars. The company’s year-end filing records a brief trial and its suspension. Holding bitcoin in a company account and selling a car for it turned out to be two different decisions.',
    ],
    sources: [
      ['Tesla’s first disclosure to the SEC', 'https://www.sec.gov/Archives/edgar/data/1318605/000156459021004599/tsla-10k_20201231.htm'],
      ['Tesla’s year-end account of the payment trial', 'https://www.sec.gov/Archives/edgar/data/1318605/000156459022000796/tsla-10k_20211231.htm'],
    ],
  },
  {
    id: 'tether-settlement',
    label: 'Tether and Bitfinex settle',
    title: 'Who stands behind a digital dollar?',
    date: 'February 23, 2021',
    paragraphs: [
      'New York’s attorney general announced an $18.5 million settlement with Tether and Bitfinex. The investigation found that the companies had overstated Tether’s reserves and had failed to disclose transfers between them. The agreement required reporting on reserves and an end to covered activity with New York customers.',
    ],
    sources: [
      ['New York attorney general’s settlement announcement', 'https://ag.ny.gov/press-release/2021/attorney-general-james-ends-virtual-currency-trading-platform-bitfinexs-illegal'],
      ['Tether and Bitfinex’s response', 'https://tether.io/news/tether-and-bitfinex-reach-settlement-with-new-york-attorney-generals-office/'],
    ],
  },
  {
    id: 'tulip-trading',
    label: 'Tulip Trading',
    title: 'Can a court make a developer move someone’s coins?',
    date: 'February 24, 2021 – April 16, 2024',
    paragraphs: [
      'Tulip Trading, a company associated with Craig Wright, claimed it had lost access to Bitcoin worth billions of dollars. It asked a court to make developers take steps that would let it move the coins. Amaury Séchet and Jason B. Cox were among the people it sued.',
      'The Court of Appeal allowed the case to proceed. Tulip discontinued it in April 2024 before trial. The case turned an old technical question into a legal one: if developers can publish an update, when does that give them control over other people’s money?',
    ],
    sources: [
      ['High Court order recording when the claim was issued', 'https://bitcoindefense.org/assets/documents/2023.10.30-Wright-v-BTC-Core-Order-from-17-October-2023-sealed.pdf'],
      ['Court of Appeal judgment on whether the claim could proceed', 'https://www.judiciary.uk/wp-content/uploads/2023/02/Tulip-v-Van-Der-Laan-judgment-030223.pdf'],
      ['High Court case names and parties', 'https://www.judiciary.uk/judgments/copa-v-wright-and-others/'],
      ['High Court account of Tulip’s discontinuance', 'https://www.judiciary.uk/wp-content/uploads/2024/12/COPA-v-Wright-Approved-Judgment-on-Liability-for-Contempt-2024-EWHC-3315-Ch.pdf'],
    ],
  },
  {
    id: 'beeple-auction',
    label: 'Beeple sells at Christie’s',
    title: 'Beeple’s digital collage sells for $69.3 million',
    date: 'March 11, 2021',
    paragraphs: [
      'Christie’s auctioned Beeple’s collage of 5,000 images along with an NFT, a unique token whose owner can be recorded on Ethereum. Anyone could see the image, while only the buyer received the token. A kind of software many people knew for payments now had an auction room talking about digital ownership.',
    ],
    sources: [
      ['Christie’s auction result', 'https://press.christies.com/results-beeples-purely-digital-nft-based-work-of-art-achieves-693-million-at-christies-1/?lang=eng'],
    ],
  },
  {
    id: 'cftc-coinbase-litecoin',
    title: "Coinbase pays $6.5 million in a case that includes Litecoin wash trading",
    date: 'March 19, 2021',
    paragraphs: [
      "The U.S. Commodity Futures Trading Commission announced a settlement with Coinbase over inaccurate transaction reporting and wash trades. Its order found that an unnamed employee bought and sold against their own orders on Coinbase’s GDAX Litecoin–Bitcoin market in 2016, making it look busier than it was.",
      "The order covers trades on GDAX before Litecoin became available in Coinbase’s consumer app. The finding describes the trades. The regulator calls the trader Employee A.",
    ],
    related: [["Coinbase’s retail Litecoin listing", "coinbase-adds-litecoin"]],
    sources: [
      ["The CFTC’s settlement announcement", "https://www.cftc.gov/PressRoom/PressReleases/8369-21"],
      ["The CFTC order, including the trading dates", "https://www.cftc.gov/media/5796/enfcoinbaseorder031921/download"],
    ],
  },
  {
    id: 'bitcoin-fog-arrest',
    label: 'Roman Sterlingov arrested in the Bitcoin Fog case',
    title: 'Federal agents arrest Roman Sterlingov at Los Angeles airport',
    date: 'April 27, 2021',
    paragraphs: [
      'Agents arrested Sterlingov at Los Angeles International Airport. Prosecutors said he operated Bitcoin Fog, a service that had mixed bitcoin since 2011. Sterlingov disputed that he ran it. The case would turn in part on whether investigators could tie the person to the service through the public ledger and other records.',
    ],
    sources: [
      ['The Justice Department’s announcement of the arrest', 'https://www.justice.gov/usao-dc/pr/individual-arrested-and-charged-operating-notorious-darknet-cryptocurrency-mixer'],
      ['The appeals court’s account of the evidence and defense', 'https://media.cadc.uscourts.gov/opinions/docs/2026/09/24-3161-2194974.pdf'],
    ],
  },
  {
    id: 'lotus',
    label: 'Lotus v1 begins',
    title: 'Start it by giving it away',
    date: 'June 21, 2021',
    paragraphs: [
      'Lotus started a new chain from the Bitcoin ABC codebase on June 21. Its first block carried a line from John 1:1 about the Logos. The original Lotus site described giving Lotus as a way to show appreciation.',
      'Tobias Ruck contributed to lotusd and wrote Chronik. Maff built the explorer. Mags maintained Vase and built the blog. Nghia Cao built SendLotus and ran GiveLotus2Vietnam. Sean Ballard kept people coming together at online meetings. The chain was new. The relationships that made it useful had to be built by hand.',
      'Lotus v1 was the smallest version that could test the idea. It tied new issuance to mining difficulty and burned part of transaction fees. Chancellor later wrote that the community lacked the resources to keep momentum, and users had few reasons to come back. Looking back, he also sees a missing financial reason to take a chance early. Lotus v1 had no dedicated early issuance schedule.',
    ],
    sources: [
      ['Lotus 1.0.0 source and genesis', 'https://github.com/givelotus/lotusd/blob/5523955d97961f98c4656d26bbf69ed954248d75/src/chainparams.cpp'],
      ['Lotus v1 issuance rules', '/legacy/specs/subsidy/'],
      ['Chancellor’s published account of why Lotus v1 stalled', '/writing/what-comes-after-bitcoin/'],
      ['Original GiveLotus project description', 'https://github.com/givelotus/givelotus.github.io/blob/20c62a0cd97542d8fda710b1f57b41b685ac2757/content/en/about/_index.html'],
      ['Original project credits', 'https://github.com/givelotus/givelotus.github.io/blob/ffd6f1f0b215ef908a25a25a5d08c0f4641b047d/app/pages/credits.vue#L75-L138'],
      ['Bitcoin ABC’s eCash rename announcement', 'https://www.bitcoinabc.org/2021-06-28-ecash-wealth-redefined/'],
    ],
  },
  {
    id: 'ecash',
    label: 'Bitcoin Cash ABC becomes eCash',
    title: 'Bitcoin Cash ABC changes its name to eCash',
    date: 'July 1, 2021',
    paragraphs: [
      'Bitcoin Cash ABC became eCash. People holding coins on that chain kept their holdings through the rename. Lotus, launched just days before, had borrowed the ABC code and started its own ledger.',
      'Those are two different ways to continue a project. eCash carried the old balances forward. Lotus could begin with a new distribution because it began with a new first block.',
    ],
    sources: [
      ['Bitcoin ABC’s eCash rename announcement', 'https://www.bitcoinabc.org/2021-06-28-ecash-wealth-redefined/'],
      ['Lotus 1.0.0 source and genesis', 'https://github.com/givelotus/lotusd/blob/5523955d97961f98c4656d26bbf69ed954248d75/src/chainparams.cpp'],
    ],
  },
  {
    id: 'ethereum-london',
    label: 'Ethereum starts burning its base fee',
    title: 'Ethereum starts burning part of every transaction fee',
    date: 'August 5, 2021',
    paragraphs: [
      'Ethereum users had been bidding against one another to get into a block. The London upgrade introduced a price the network could calculate. When a block used more capacity than its target, the base price went up for the next block. When it used less, the price went down.',
      'Ethereum removed the base fee from circulation. The miner kept any tip and could still collect the block reward. Lotus v1, which started that June, used a different rule. It burned half of transaction fees. Both designs raised the same question. When you pay to use a network, who gets that money?',
    ],
    related: [['See Ethereum’s 2019 base-fee proposal', 'lotus-lineage-fee-burn']],
    sources: [
      ['Ethereum’s record of the London activation', 'https://ethereum.org/ethereum-forks/#london'],
      ['The original transaction fee proposal, EIP-1559', 'https://eips.ethereum.org/EIPS/eip-1559'],
      ['The Lotus v1 reward and fee rules', '/legacy/specs/subsidy/'],
    ],
  },
  {
    id: 'el-salvador-bitcoin-law',
    label: 'El Salvador’s Bitcoin Law',
    title: 'A country makes Bitcoin legal tender',
    date: 'September 7, 2021',
    paragraphs: [
      'El Salvador’s Bitcoin Law took effect. Businesses were generally required to accept Bitcoin when offered, with an exception for people without the technology needed to transact. It was the first country to give Bitcoin legal-tender status.',
      'The government launched Chivo, a phone app that held dollars and bitcoin. It offered people $30 worth of bitcoin to try it.',
      'A reform in 2025 made private-sector acceptance voluntary and limited the public sector’s role.',
    ],
    related: [['See what happened after the $30 bonus', 'chivo-after-the-bonus']],
    sources: [
      ['IMF’s account of the Bitcoin Law taking effect', 'https://www.elibrary.imf.org/view/journals/002/2025/068/article-A001-en.xml'],
      ['IMF’s 2022 report on Chivo and the $30 bonus', 'https://www.imf.org/-/media/files/publications/cr/2022/english/1slvea2022001.pdf'],
      ['El Salvador’s executive director on the 2025 changes', 'https://www.elibrary.imf.org/view/journals/002/2025/058/article-A003-en.xml'],
    ],
  },
  {
    id: 'cftc-tether-order',
    label: 'The CFTC’s Tether order',
    title: 'What the reserve records showed',
    date: 'October 15, 2021',
    paragraphs: [
      'The U.S. Commodity Futures Trading Commission ordered Tether to pay $41 million. The regulator found that in a 26-month sample covering 2016 through 2018, Tether held sufficient fiat reserves in its accounts to cover circulating tokens on 27.6% of days.',
      'The order concerned claims about reserves. The separate question of who moved Bitcoin’s price belongs to the research and the trading record.',
    ],
    sources: [
      ['The CFTC’s findings and order', 'https://www.cftc.gov/PressRoom/PressReleases/8450-21'],
    ],
  },
  {
    id: 'taproot',
    label: 'Taproot activates',
    title: 'More ways to set conditions on a payment',
    date: 'November 14, 2021',
    paragraphs: [
      'Bitcoin activated Taproot at block 709,632. It brought Schnorr signatures and a way to reveal only the spending conditions a payment actually used. A cooperative spend could reveal less about the other terms the parties had agreed to.',
    ],
    sources: [
      ['Bitcoin Core’s Taproot release notes', 'https://bitcoincore.org/en/releases/0.21.1/'],
      ['Bitcoin block 709,632', 'https://www.blockchain.com/explorer/blocks/btc/709632'],
    ],
  },
  {
    id: 'kleiman',
    label: 'Kleiman v. Wright',
    title: 'A jury weighs a claim to early Bitcoin',
    date: 'December 6, 2021',
    paragraphs: [
      'David Kleiman’s estate claimed that Kleiman and Craig Wright were partners and that the estate was owed half of the bitcoin allegedly mined in that partnership. The jury rejected the partnership claim and separately awarded $100 million to W&K Info Defense Research on a claim involving property.',
      'The trial decided claims between the parties. Wright’s claim to have created Bitcoin would be tried directly in another court.',
    ],
    sources: [
      ['The trial docket and December 6 verdict', 'https://dockets.justia.com/docket/florida/flsdce/9%3A2018cv80176/521536'],
      ['The Eleventh Circuit’s account of the verdict and appeal', 'https://media.ca11.uscourts.gov/opinions/unpub/files/202211150.pdf'],
    ],
  },
  {
    id: 'bitfinex-arrests',
    label: 'Bitfinex theft arrests',
    title: 'Six years later, investigators make arrests',
    date: 'February 8, 2022',
    paragraphs: [
      'U.S. agents arrested Ilya Lichtenstein and Heather Morgan in the investigation of bitcoin stolen from Bitfinex in 2016. Lichtenstein admitted to the theft. Both later pleaded guilty to roles in laundering the proceeds.',
      'The case showed how a public record could remain relevant to investigators years after an exchange breach.',
    ],
    sources: [
      ['Justice Department’s February 8 arrest announcement', 'https://www.justice.gov/archives/opa/pr/two-arrested-alleged-conspiracy-launder-45-billion-stolen-cryptocurrency'],
      ['The case record and plea information', 'https://www.justice.gov/usao-dc/2016-bitfinex-hack'],
    ],
  },
  {
    id: 'chivo-after-the-bonus',
    label: 'Chivo after the $30 bonus',
    title: 'After the $30 ran out, who kept using Chivo?',
    date: 'April 2022',
    paragraphs: [
      'Fernando Alvarez, David Argente and Diana Van Patten surveyed 1,800 households in person in February. They estimated that about one in five Salvadoran adults kept using Chivo after spending the $30 bonus. When they did use the app to pay or send money, they used dollars more often than bitcoin.',
      'A bonus can get a wallet onto a phone. The next time someone pays for groceries, the wallet has to earn its place.',
    ],
    related: [['Read about the launch of Chivo', 'el-salvador-bitcoin-law']],
    sources: [
      ['Alvarez, Argente and Van Patten’s April 2022 working paper', 'https://www.nber.org/system/files/working_papers/w29968/revisions/w29968.rev0.pdf'],
      ['Read the survey methods and findings in the paper', 'https://www.nber.org/system/files/working_papers/w29968/w29968.pdf'],
    ],
  },
  {
    id: 'terrausd-run',
    label: 'TerraUSD and Luna',
    title: 'TerraUSD falls below $1 as holders rush to sell',
    date: 'May 7, 2022',
    paragraphs: [
      'TerraUSD was designed to trade for $1. Its software let holders turn in one TerraUSD for a dollar’s worth of newly created Luna, before fees. Anyone who wanted cash then needed a buyer for the Luna.',
      'On May 7, large holders began pulling TerraUSD from Anchor, a service that had offered nearly 20% a year on deposits, paid in TerraUSD. Others followed. Some sold TerraUSD directly. Others swapped for Luna and sold it, pushing down Luna’s price. At a lower price the software had to create more Luna with each swap, adding to the pressure. By May 13, TerraUSD had fallen below 20 cents.',
    ],
    related: [['What did Tether hold in reserve?', 'cftc-tether-order'], ['What do U.S. payment stablecoin rules require?', 'stablecoin-law']],
    sources: [
      ['Liu, Makarov and Schoar trace withdrawals, sales and swaps in Sections 4.1 and 4.2', 'https://www.nber.org/system/files/working_papers/w31160/w31160.pdf'],
      ['Federal Reserve economists explain the TerraUSD and Luna run', 'https://libertystreeteconomics.newyorkfed.org/2023/07/runs-on-stablecoins/'],
    ],
  },
  {
    id: 'tornado-cash-sanctions',
    label: 'U.S. Treasury sanctions Tornado Cash',
    title: 'U.S. sanctions reach a privacy tool on Ethereum',
    date: 'August 8, 2022',
    paragraphs: [
      'The U.S. Treasury sanctioned Tornado Cash and listed addresses of its programs. Treasury cited stolen funds it said had passed through the service, including funds taken by the North Korean Lazarus Group. The listing restricted what people subject to U.S. sanctions law could do with those addresses.',
      'A law could tell people to stay away, while the programs themselves still ran on Ethereum. Were those programs property that Treasury had the power to block?',
    ],
    sources: [
      ['Treasury’s original sanctions announcement', 'https://home.treasury.gov/news/press-releases/jy0916'],
      ['The Fifth Circuit’s account of the designation and the contracts', 'https://www.ca5.uscourts.gov/opinions/pub/23/23-50669-CV0.pdf'],
    ],
  },
  {
    id: 'pertsev-arrest',
    label: 'Dutch investigators arrest Alexey Pertsev',
    title: 'Dutch agents arrest a Tornado Cash developer in Amsterdam',
    date: 'August 10, 2022',
    paragraphs: [
      'Two days after the U.S. sanctions announcement, Dutch financial investigators arrested Alexey Pertsev, one of the developers who built Tornado Cash. Their investigation had started in June. They suspected him of concealing criminal funds and helping launder them through the service.',
    ],
    sources: [
      ['The Dutch financial investigation service’s arrest announcement', 'https://www.fiod.nl/arrest-of-suspected-developer-of-tornado-cash/'],
      ['The Fifth Circuit’s account naming Pertsev', 'https://www.ca5.uscourts.gov/opinions/pub/23/23-50669-CV0.pdf'],
    ],
  },
  {
    id: 'avalanche-on-ecash',
    label: 'eCash launches Avalanche post-consensus',
    title: 'eCash starts voting on blocks after miners make them',
    date: 'September 14, 2022',
    paragraphs: [
      'Miners still produced blocks by doing computing work. With Avalanche post-consensus, voting nodes asked samples of their peers whether to accept a block. Once the votes settled, the nodes could keep that block in place even if a competing chain appeared later.',
    ],
    sources: [
      ['Bitcoin ABC’s account of the September upgrade', 'https://www.bitcoinabc.org/2022-09-29-avalanche-post-consensus/'],
    ],
    related: [['eCash starts paying the nodes that vote', 'ecash-staking-rewards'], ['eCash starts voting before the next block', 'ecash-preconsensus']],
  },
  {
    id: 'ethereum-merge',
    label: 'Ethereum switches from mining to staking',
    title: 'Ethereum turns off mining and keeps its ledger',
    date: 'September 15, 2022',
    paragraphs: [
      'Ethereum kept its accounts, programs and transaction history. It changed who could add the next block. Mining machines had competed by doing computing work. Under the new rules, validators would lock up ether and could lose part of it for certain violations.',
      'The Ethereum project estimates that the change cut the network’s energy use by more than 99.9%. The immediate change was who secured the ledger and what it cost them to do it.',
    ],
    sources: [
      ['Ethereum’s record and explanation of The Merge', 'https://ethereum.org/roadmap/merge/'],
    ],
  },
  {
    id: "bitcoin-cash-city-return",
    title: "A visitor finds the limits of living on Bitcoin Cash",
    date: "November 2022",
    paragraphs: [
      "Jonathan Silverblood returned to Townsville and spent 69 nights trying to pay in Bitcoin Cash wherever he could. He found businesses that would take it. He also reported that some shops had trouble with the payment setup, found the bookkeeping burdensome, or did not want the risk of a changing exchange rate.",
      "Townsville showed both what local adoption could accomplish and what it asked of merchants. A shop that could take a payment still had to work out what it would be worth by the time wages and bills came due.",
    ],
    sources: [
      ["Jonathan Silverblood talks through his Townsville stay", "https://www.youtube.com/watch?v=CPDr4RzjDX4"],
    ],
  },
  {
    id: 'ftx-collapse',
    label: 'FTX files for bankruptcy',
    title: 'FTX customers find out who was holding their money',
    date: 'November 11, 2022',
    paragraphs: [
      'FTX filed for bankruptcy. A balance on its website had looked like money a customer could take out any time. Prosecutors later showed that Sam Bankman-Fried used billions in customer money, including to repay debts at his trading firm, Alameda Research. A jury convicted him in 2023 and a judge sentenced him to 25 years the following March.',
    ],
    sources: [
      ['The court filing recording the November 11 bankruptcy', 'https://www.justice.gov/criminal-fraud/file/1593626/dl'],
      ['The verdict, customer deposits and the 2024 sentence', 'https://www.justice.gov/archives/opa/pr/samuel-bankman-fried-sentenced-25-years-his-orchestration-multiple-fraudulent-schemes'],
    ],
  },
  {
    id: 'bitcoin-first-inscription',
    label: 'The first Ordinals inscription',
    title: 'A 793-byte picture turns up in a Bitcoin block',
    date: 'December 14, 2022',
    paragraphs: [
      'A tiny PNG image became the first mainnet Ordinals inscription. Casey Rodarmor’s software used its own way of following individual pieces of bitcoin and associating them with data. Soon people were bidding for space in Bitcoin blocks to publish digital objects alongside ordinary payments.',
    ],
    sources: [
      ['The first inscription and its timestamp', 'https://ordinals.com/inscription/0'],
      ['Rodarmor’s account of how inscriptions work', 'https://casey.github.io/blog/the-bip/'],
    ],
  },
  {
    id: 'dorsey-funds-nostr',
    title: "Twitter’s co-founder sends about 14 bitcoin to Nostr’s creator",
    date: 'December 15, 2022',
    paragraphs: [
      "Jack Dorsey gave fiatjaf about 14 bitcoin to fund Nostr development. Fiatjaf later published an account of the grants and bounties paid out of the donation. Nostr let people carry their identity between apps. The gift let one of the people working on it pay others to improve it.",
    ],
    sources: [
      ["Contemporaneous reporting on the donation", "https://www.coindesk.com/tech/2022/12/15/jack-dorsey-gives-decentralized-social-network-nostr-14-btc-in-funding"],
      ["Fiatjaf’s public record of awards from the donation", "https://nostr.com/naddr1qqyxvepkv33nxdmrqgsrhuxx8l9ex335q7he0f09aej04zpazpl0ne2cgukyawd24mayt8grqsqqqa28qjqkz8"],
    ],
  },
  {
    id: 'chipmixer-seizure',
    label: 'German and U.S. authorities take down ChipMixer',
    title: 'Germany seizes ChipMixer’s servers while the U.S. charges its alleged operator',
    date: 'March 15, 2023',
    paragraphs: [
      'German police seized ChipMixer’s servers. U.S. authorities seized two domains and announced charges against its alleged operator, Minh Quốc Nguyễn. Prosecutors accused him of money laundering, unlicensed money transmission and identity theft.',
    ],
    sources: [
      ['The Justice Department’s account of the takedown and charges', 'https://www.justice.gov/archives/opa/pr/justice-department-investigation-leads-takedown-darknet-cryptocurrency-mixer-processed-over-3'],
    ],
  },
  {
    id: 'keene-bitcoin-case',
    label: 'The Keene bitcoin case',
    title: 'Aria DiMezzo gets 18 months over bitcoin sales in New Hampshire',
    date: 'April 25, 2023',
    paragraphs: [
      'Aria DiMezzo sold bitcoin for dollars through bank accounts in her name and in the name of the Reformed Satanic Church, which she founded. She was sentenced to 18 months for running an unlicensed money-transmitting business. In the same case, Nobody, formerly Richard Paul, pleaded guilty to wire fraud. Ian Freeman later received an eight-year sentence, which a federal appeals court upheld in 2025.',
    ],
    sources: [
      ['DiMezzo’s sentence and the name of her organization', 'https://www.justice.gov/usao-nh/pr/keene-woman-sentenced-18-months-operating-unlicensed-money-transmitting-business'],
      ['Nobody’s plea', 'https://www.justice.gov/usao-nh/pr/three-plead-guilty-wire-fraud-connection-unlawful-virtual-currency-sales-business'],
      ['The federal appeals court’s Freeman ruling', 'https://www.govinfo.gov/content/pkg/USCOURTS-ca1-23-01839/pdf/USCOURTS-ca1-23-01839-0.pdf'],
    ],
  },
  {
    id: 'dorsey-opensats',
    title: "Dorsey’s #startsmall gives OpenSats $10 million",
    date: 'May 4, 2023',
    paragraphs: [
      "The nonprofit OpenSats announced a $10 million gift from Jack Dorsey’s #startsmall. It would pay people to build and maintain open-source software for Bitcoin, Nostr and related projects. OpenSats set aside funding specifically for Nostr work, including apps, relays and the libraries other developers use.",
    ],
    sources: [
      ["The OpenSats announcement", "https://opensats.org/blog/opensats-receives-additional-funding-of-dollar10m-from-startsmall"],
      ["The Nostr Fund and what it supports", "https://opensats.org/funds/nostr"],
    ],
  },
  {
    id: 'storm-semenov-charges',
    label: 'U.S. charges Roman Storm and Roman Semenov',
    title: 'U.S. agents arrest Roman Storm and prosecutors charge two Tornado Cash founders',
    date: 'August 23, 2023',
    paragraphs: [
      'Prosecutors unsealed charges against Roman Storm and Roman Semenov, including conspiracies to launder money, violate sanctions and operate an unlicensed money-transmitting business. Agents arrested Storm in Washington state. Prosecutors said Semenov was at large when they announced the case.',
    ],
    sources: [
      ['The Southern District of New York’s announcement', 'https://www.justice.gov/usao-sdny/pr/tornado-cash-founders-charged-money-laundering-and-sanctions-violations'],
      ['The indictment against Storm and Semenov', 'https://www.justice.gov/d9/2023-08/u.s._v._storm_and_semenov_indictment.pdf'],
    ],
  },
  {
    id: 'ecash-staking-rewards',
    label: 'eCash activates staking rewards',
    title: 'eCash gives voting nodes a share of the block reward',
    date: 'November 15, 2023',
    paragraphs: [
      'The upgrade directed 10 percent of each block reward to an address chosen from the Avalanche network. To qualify, operators had to run a voting node and prove they controlled enough XEC. The reward gave operators a reason to keep those nodes online. Miners still made the blocks.',
    ],
    sources: [
      ['Bitcoin ABC’s release notes for the November 2023 upgrade', 'https://www.bitcoinabc.org/doc/release-notes/release-notes-0.28.0.html'],
      ['eCash explains who can qualify for rewards', 'https://e.cash/staking'],
    ],
    related: [['The earlier vote on blocks', 'avalanche-on-ecash']],
  },
  {
    id: 'spot-bitcoin-funds',
    label: 'U.S. spot Bitcoin funds',
    title: 'Bitcoin reaches ordinary brokerage accounts',
    date: 'January 10, 2024',
    paragraphs: [
      'The SEC approved exchange rule changes letting U.S. exchanges list spot Bitcoin products. A person could get exposure to Bitcoin through fund shares in a brokerage account. Holding those shares gives people a different experience from keeping coins in a wallet and paying someone directly.',
    ],
    sources: [
      ['The SEC’s January 10 order', 'https://www.sec.gov/files/rules/sro/nysearca/2024/34-99306.pdf'],
    ],
  },
  {
    id: 'ethereum-dencun',
    title: 'Ethereum makes room for cheaper rollup data',
    date: 'March 13, 2024',
    paragraphs: [
      'The Dencun upgrade added temporary bundles of data, called blobs, so rollups could post batches more cheaply. The old plan to run transactions on separate shard chains gave way to scaling the space for data. A rollup uses Ethereum to publish data and settle results. A sidechain can run under its own rules for who decides which transactions stand.',
    ],
    sources: [
      ['The Ethereum Foundation’s Dencun announcement', 'https://blog.ethereum.org/2024/02/27/dencun-mainnet-announcement'],
      ['Ethereum’s explanation of the updated sharding plan', 'https://ethereum.org/roadmap/danksharding/'],
    ],
  },
  {
    id: 'goklu-localbitcoins',
    label: 'The LocalBitcoins case in Queens',
    title: 'A Queens trader gets 16 months after trading bitcoin with an undercover agent',
    date: 'March 14, 2024',
    paragraphs: [
      'Mustafa Goklu offered cash for bitcoin on LocalBitcoins under the name Mustangy. He exchanged about $133,000 with an undercover DEA agent after being told the bitcoin came from drug trafficking. A jury convicted him of money laundering and running an unlicensed money-transmitting business. A federal judge in Brooklyn sentenced him to 16 months.',
    ],
    sources: [
      ['Brooklyn federal prosecutors’ account of the sentence', 'https://www.justice.gov/usao-edny/pr/queens-man-sentenced-16-months-prison-laundering-bitcoin-and-operating-unlicensed'],
    ],
  },
  {
    id: 'samourai-arrests',
    label: 'Samourai Wallet’s founders are arrested',
    title: 'Agents arrest the Samourai Wallet founders in the U.S. and Portugal',
    date: 'April 24, 2024',
    paragraphs: [
      'Samourai Wallet let people join their bitcoin payments to make the trail harder to follow. Users held their own keys, and Samourai ran the service that coordinated the shared transactions. Prosecutors charged founders Keonne Rodriguez and William Lonergan Hill with conspiring to launder money and operate an unlicensed money-transmitting business. Rodriguez was arrested in Pennsylvania and Hill in Portugal.',
    ],
    sources: [
      ['The Justice Department’s announcement of the arrests and charges', 'https://www.justice.gov/usao-sdny/pr/founders-and-ceo-cryptocurrency-mixing-service-arrested-and-charged-money-laundering'],
    ],
  },
  {
    id: 'pertsev-sentencing',
    label: 'Dutch court sentences Alexey Pertsev',
    title: 'A Dutch court sentences Alexey Pertsev to five years and four months',
    date: 'May 14, 2024',
    paragraphs: [
      'A Dutch district court convicted Pertsev of money laundering. It held him responsible for his part in developing and operating Tornado Cash after finding that he and his co-founders knew the service was being used to launder criminal proceeds. Pertsev appealed.',
    ],
    sources: [
      ['The Dutch court’s English summary of its decision', 'https://www.rechtspraak.nl/organisatie-en-contact/organisatie/rechtbanken/rechtbank-oost-brabant/nieuws/2024/05/developer-of-tornado-cash-gets-jail-sentence-for-laundering-billions-of-dollars-in-cryptocurrency'],
      ['Brief filed in Pertsev’s appeal', 'https://coincenter.org/wp-content/uploads/2025/06/2025-05-16-Pertsev-Brief-Pertsev-FINAL.pdf'],
    ],
  },
  {
    id: 'bitcoin-kiosks-new-york',
    label: 'Bitcoin ATMs in New York laundromats',
    title: 'A New York jury convicts the operator of dozens of bitcoin ATMs',
    date: 'May 16, 2024',
    paragraphs: [
      'Robert Taylor had bitcoin kiosks in at least 46 New York City locations, mostly laundromats. Manhattan prosecutors said the machines turned more than $5.6 million in cash into bitcoin from 2017 to 2018. A state jury convicted Taylor on seven counts, including operating an unlicensed money-transmission business, tax fraud and filing false documents.',
    ],
    sources: [
      ['Manhattan district attorney’s announcement of the trial verdict', 'https://manhattanda.org/d-a-bragg-announces-trial-conviction-in-citywide-illegal-bitcoin-atm-operation/'],
    ],
  },
  {
    id: 'the-london-case',
    label: 'COPA v. Wright',
    title: 'A court answers the Satoshi claim',
    date: 'May 20, 2024',
    paragraphs: [
      'The High Court in London found that Craig Wright did not write the Bitcoin whitepaper, create Bitcoin, or operate as Satoshi Nakamoto.',
      'Forensic specialists examined Wright’s documents. Bitcoin developer Pieter Wuille traced early changes to the software and explained when they happened. The judge singled out Wuille’s written evidence for its importance in cross-examination. The court also considered an animation prepared by the developers that showed Wright editing purported drafts of the whitepaper.',
    ],
    sources: [
      ['The High Court’s May 2024 identity judgment', 'https://www.judiciary.uk/wp-content/uploads/2024/05/COPA-v-Wright-Judgment.pdf'],
      ['July judgment covering the related claims', 'https://www.judiciary.uk/judgments/copa-v-wright-and-others/'],
    ],
  },
  {
    id: 'bitcoin-fog-sentencing',
    label: 'Bitcoin Fog sentencing',
    title: 'Roman Sterlingov receives a 12½-year sentence in the Bitcoin Fog case',
    date: 'November 8, 2024',
    paragraphs: [
      'A federal judge sentenced Sterlingov to 150 months. A jury had found him guilty on money laundering and unlicensed money transmission counts. The government used blockchain analysis alongside other evidence. The defense disputed the links investigators drew between him and the mixer.',
    ],
    sources: [
      ['The Justice Department’s sentencing announcement', 'https://www.justice.gov/usao-dc/pr/operator-bitcoin-fog-sentenced-more-12-years-prison-running-notorious-darknet'],
      ['The appeals opinion recounting the arguments over the evidence', 'https://media.cadc.uscourts.gov/opinions/docs/2026/09/24-3161-2194974.pdf'],
    ],
  },
  {
    id: 'helix-sentencing',
    label: 'Helix sentencing',
    title: 'A federal judge sentences the Helix operator to three years',
    date: 'November 15, 2024',
    paragraphs: [
      'Larry Dean Harmon had pleaded guilty to conspiring to launder money. The sentencing record described a paid mixer that worked with darknet marketplaces. The judge also ordered forfeiture of assets tied to Helix.',
    ],
    sources: [
      ['The Justice Department’s sentencing announcement', 'https://www.justice.gov/usao-dc/pr/operator-helix-darknet-cryptocurrency-mixer-sentenced-money-laundering-conspiracy'],
    ],
  },
  {
    id: 'tornado-cash-appeal',
    label: 'Court rules on the Tornado Cash contracts',
    title: 'A U.S. appeals court draws a line around code nobody controls',
    date: 'November 26, 2024',
    paragraphs: [
      'The Fifth Circuit ruled that Tornado Cash’s unchangeable smart contracts fell outside Treasury’s authority to sanction property under the law it had used. Nobody could own or control those particular contracts in the way the statute required.',
      'The case turned on those contracts and that sanctions law. A separate criminal case against a co-founder would put different conduct before a jury.',
    ],
    sources: [
      ['The Fifth Circuit’s opinion in Van Loon v. Treasury', 'https://www.ca5.uscourts.gov/opinions/pub/23/23-50669-CV0.pdf'],
    ],
  },
  {
    id: 'tornado-cash-delisting',
    label: 'Treasury removes Tornado Cash from the sanctions list',
    title: 'U.S. Treasury lifts the Tornado Cash sanctions',
    date: 'March 21, 2025',
    paragraphs: [
      'Treasury removed Tornado Cash from its sanctions list. It cited a review of the legal and policy questions raised by financial software. The department reiterated its concern about North Korean theft and money laundering.',
    ],
    sources: [
      ['Treasury’s delisting announcement', 'https://home.treasury.gov/news/press-releases/sb0057'],
    ],
  },
  {
    id: 'stablecoin-law',
    label: 'The U.S. stablecoin law',
    title: 'The U.S. writes rules for dollars that move as tokens',
    date: 'July 18, 2025',
    paragraphs: [
      'A dollar stablecoin is a token meant to stay worth one dollar. Tether had already put the idea to work on Bitcoin years before. By 2025, U.S. lawmakers treated the tokens as a possible payment system. The GENIUS Act set federal rules for payment stablecoin issuers, including requirements for reserves and redemption.',
    ],
    sources: [
      ['The GENIUS Act as enacted', 'https://www.govinfo.gov/content/pkg/PLAW-119publ27/html/PLAW-119publ27.htm'],
    ],
  },
  {
    id: 'tornado-cash-verdict',
    label: 'Roman Storm’s jury returns a split verdict',
    title: 'Tornado Cash co-founder Roman Storm is convicted on one count',
    date: 'August 6, 2025',
    paragraphs: [
      'A federal jury found Roman Storm guilty of conspiring to operate an unlicensed money-transmitting business. The jury could not agree on the money laundering or sanctions conspiracy counts.',
      'The case asked what Storm did in operating the service. The earlier appeals ruling had asked whether Treasury could sanction the unchangeable programs as property.',
    ],
    sources: [
      ['The Justice Department’s announcement of the conviction', 'https://www.justice.gov/usao-sdny/pr/founder-tornado-cash-crypto-mixing-service-convicted-knowingly-transmitting-criminal'],
      ['The jury’s signed verdict form', 'https://complianceconcourse.willkie.com/app/uploads/2025/08/20250807-Roman-Storm-Tornado-Cash-Verdict.pdf'],
    ],
  },
  {
    id: 'roger-ver-tax-agreement',
    label: 'Roger Ver’s tax agreement',
    title: 'Roger Ver and U.S. prosecutors reach a tax agreement',
    date: 'October 14, 2025',
    paragraphs: [
      'After his 2024 arrest in Spain on U.S. tax charges, early Bitcoin promoter Roger Ver reached a deferred prosecution agreement. Under its terms, he acknowledged that his 2016 filings did not report all his bitcoin and agreed to pay back taxes, interest and penalties.',
    ],
    sources: [
      ['The Justice Department’s account of the agreement', 'https://www.justice.gov/opa/pr/roger-ver-admits-misconduct-and-enters-deferred-prosecution-agreement'],
      ['The agreement filed in court', 'https://www.justice.gov/opa/media/1416281/dl'],
    ],
  },
  {
    id: 'samourai-sentencing',
    label: 'Samourai Wallet sentencing',
    title: 'Samourai Wallet’s founders receive federal prison sentences',
    date: 'November 6–19, 2025',
    paragraphs: [
      'Keonne Rodriguez and William Lonergan Hill had each pleaded guilty to conspiring to operate an unlicensed money-transmitting business that knowingly handled criminal proceeds. The federal court sentenced Rodriguez to five years and Hill to four.',
    ],
    sources: [
      ['The April 2024 indictment', 'https://www.justice.gov/usao-sdny/media/1349321/dl'],
      ['The Southern District of New York’s sentencing announcement', 'https://www.justice.gov/usao-sdny/pr/founders-samourai-wallet-cryptocurrency-mixing-service-sentenced-five-and-four-years'],
    ],
  },
  {
    id: 'ecash-preconsensus',
    label: 'eCash launches Avalanche pre-consensus',
    title: 'eCash starts voting on payments before the next block',
    date: 'November 15, 2025',
    paragraphs: [
      'The upgrade went live at block 923,347. Avalanche nodes could agree on a payment while it was still waiting to go into a block. A shop watching those votes could check the result without waiting for the next block. Miners still produced the blocks that recorded the payments.',
      'The same upgrade let voting nodes agree in advance on who should receive the next block’s staking reward.',
    ],
    sources: [
      ['eCash’s record of the mainnet activation', 'https://e.cash/blog/preconsensus-launch'],
      ['Bitcoin ABC’s release notes for the November 2025 upgrade', 'https://www.bitcoinabc.org/doc/release-notes/release-notes-0.32.0.html'],
    ],
    related: [['The earlier vote on blocks', 'avalanche-on-ecash'], ['Where the staking reward came from', 'ecash-staking-rewards']],
  },
  {
    id: 'lotus-v2',
    label: 'Lotus takes shape',
    title: 'What would make people show up early and come back?',
    date: 'January 18, 2026',
    paragraphs: [
      'In What Comes After Bitcoin, Chancellor described a second attempt. The monetary design adds a larger block reward early on which gradually declines. Continued issuance still responds to mining work. The idea is to give early miners more reason to help start the network, while making it possible to keep getting Lotus into people’s hands over time.',
      'The block-size and funding fights showed what it takes to change a live chain. People already own coins, and wallets, miners and exchanges rely on the rules they know. Change enough rules at once and part of the network can keep running the old ones. Lotus starts with a separate ledger so its core rules for payments, fees and spending conditions can work together from the first block. That also means building a network of users from scratch. The public launch is still ahead.',
      'Vase is the wallet for paying someone. Rapture gives small payments another job as postage for messages. That needs a simple coin that can carry many tiny payments. If the fee costs more than the stamp or a payment takes too long to check, the design stops working for a busy inbox.',
      'The current development effort works from the earlier code and designs a separate network with its own starting block. A development build has recorded a real wallet payment on a test network. The public network and its launch settings are still in development.',
    ],
    related: [['See when Ethereum started burning the base fee', 'ethereum-london']],
    sources: [
      ['Chancellor’s January 18 essay', '/writing/what-comes-after-bitcoin/'],
      ['Development rules for issuance and genesis', '/developers/specs/consensus/'],
      ['The design rationale and references', '/developers/specs/rationale/'],
      ['Lotus tree and state commitments', '/developers/specs/decisions/commitments-and-state/'],
      ['How Lotus peers reconcile transactions in Snowstorm', '/developers/specs/snowstorm/'],
      ['The recorded Vase payment', '/learn/payment/'],
      ['Rapture and payments in conversations', '/rapture/'],
    ],
    parallel: {
      title: 'The ideas Lotus, Vase and Rapture build on',
      events: [
        { id: 'lotus-lineage-stealth', date: 'January 6, 2014', title: 'Stealth addresses separate a public contact from a payment',
          summary: 'Peter Todd described a reusable contact address that produces a fresh destination for each payment. Rapture’s CashWeb design uses a dual-key version for payments in conversations, so receiving a stamp need not expose one permanent on-chain address. This is a feature of the app and its payment protocol.',
          source: 'https://mirror.b10c.me/lists/bitcoindev/20140114121051.GA2583%40savin/T/' },
        { id: 'lotus-lineage-segwit', date: 'December 21, 2015', title: 'SegWit separates a payment from its proof',
          summary: 'Bitcoin’s BIP 141 separated signatures from the ID people use to refer to a payment. Lotus defines its own core ID and a separate hash covering the full record, including signatures.',
          source: 'https://bips.dev/141/' },
        { id: 'lotus-lineage-mast', date: 'April 2, 2016', title: 'Johnson Lau proposes a tree of spending rules',
          summary: 'BIP 114 proposed revealing only the branch used to spend a coin. Lotus’s design lets a coin offer several paths and lets one path require several branches together, such as a signature and a withdrawal limit.',
          source: 'https://bips.dev/114/' },
        { id: 'lotus-lineage-native-tokens', date: 'November 19, 2017', title: 'Andrew Stone proposes tokens the network can check',
          summary: 'OP_GROUP proposed rules for tokens built into Bitcoin Cash. Lotus pursues the same goal with a different design. In Lotus, the rules that authorize minting also give the token its identity.',
          source: 'https://github.com/BitcoinUnlimited/BUIP/blob/master/077.md' },
        { id: 'lotus-lineage-avalanche', date: 'May 16, 2018', title: 'Team Rocket proposes reaching agreement by polling',
          summary: 'eCash later used Avalanche polling alongside mining. The Lotus design keeps miners producing blocks and develops polling to help nodes agree about conflicting payments and when blocks are final.',
          source: 'https://e.cash/avalanche.pdf' },
        { id: 'lotus-lineage-merklix', date: 'July 2018', title: 'Merklix trees let nodes compare large sets by looking at the differences',
          summary: 'Joannes Vermorel, Amaury Séchet, Shammah Chancellor and Jason Cox proposed organizing Bitcoin Cash records by their keys. Nodes can compare short fingerprints of matching branches and drill into the ones that differ. Lotus uses a Merklix tree keyed by transaction ID in its block design and also uses the idea to reconcile transactions between peers.',
          source: 'https://blog.vermorel.com/pdf/merklix-tree-for-bitcoin-2018-07.pdf' },
        { id: 'lotus-lineage-sharding', date: 'September 6, 2018', title: 'Bitcoin ABC lays out a way to split up validation work',
          summary: 'The proposal grouped records by their transaction IDs. Lotus applies that idea to both payment records and unspent coins so independent payments can be checked in parallel.',
          source: 'https://www.bitcoinabc.org/2018-09-06-sharding-bitcoin-cash/' },
        { id: 'lotus-lineage-fee-burn', date: 'April 13, 2019', title: 'Ethereum proposes burning the base fee',
          summary: 'EIP-1559 proposed taking the base fee out of circulation. Lotus uses fee burning in a different design, alongside issuance tied to mining work and its own rules for measuring demand on the network.',
          source: 'https://eips.ethereum.org/EIPS/eip-1559' },
        { id: 'lotus-lineage-turbine', date: 'July 2019', title: 'Solana asks how to ship a block in pieces',
          summary: 'Turbine breaks blocks into small pieces and adds redundancy so missing pieces can be recovered. Lotus studied that design. Its block-transfer work uses a different approach suited to peers that often already have most of the transactions.',
          source: 'https://solana.com/news/turbine---solana-s-block-propagation-protocol-solves-the-scalability-trilemma' },
        { id: 'lotus-lineage-taproot', date: 'January 19, 2020', title: 'Bitcoin formalizes Schnorr signatures and Taproot',
          summary: 'Schnorr specifies how keys authorize payments. Taproot gives a coin private alternative ways to spend it. Lotus uses the Schnorr standard with a new transaction format and its own rules for composing spending conditions.',
          source: 'https://bips.dev/341/' },
        { id: 'lotus-lineage-asert', date: 'July 31, 2020', title: 'Mark Lundeberg publishes a revised ASERT proposal',
          summary: 'Bitcoin Cash adopted this way to adjust mining difficulty and keep blocks near a target pace. Lotus specifies its own starting settings and uses mining difficulty in the formula for issuing coins.',
          source: 'https://www.bitcoinunlimited.info/nexa/da-asert.pdf' },
        { id: 'lotus-lineage-jellyfish', date: 'January 2021', title: 'The Jellyfish tree packs several steps into one disk read',
          summary: 'Diem’s paper grouped levels of a tree to make stored records cheaper to look up. Lotus’s state store applies that idea by packing four binary levels together on disk. The packing changes storage. Nodes still calculate the same binary root and verify the same proofs.',
          source: 'https://developers.diem.com/papers/jellyfish-merkle-tree/2021-01-14.pdf' },
        { id: 'lotus-lineage-firedancer', date: '2022', title: 'Firedancer splits validation work into a pipeline',
          summary: 'Jump Crypto’s Solana client assigns different steps to separate workers. Lotus’s engineering notes credit that approach for moving transaction decoding and preliminary checks ahead of the shared lock, where independent work can run in parallel.',
          source: 'https://jumpcrypto.com/resources/firedancer-reliability-efforts' },
        { id: 'lotus-lineage-codex32', date: 'February 13, 2023', title: 'Codex32 makes recovery something you can do on paper',
          summary: 'The BIP describes a checksummed way to write down a seed and split it into shares. Rapture adapts the idea for restoring a self-held account. It belongs to account recovery, outside the rules nodes use to accept a payment.',
          source: 'https://github.com/bitcoin/bips/blob/master/bip-0093.mediawiki' },
        { id: 'lotus-lineage-mdbx', date: 'Lotus development', title: 'Lotus uses MDBX, the storage engine Erigon also uses',
          summary: 'Erigon uses the independently developed MDBX engine to store live Ethereum state it needs to read quickly. Lotus also uses libmdbx for local state storage. Both can let the operating system cache memory-mapped records, while each chain defines and verifies its own ledger.',
          source: 'https://docs.erigon.tech/fundamentals/database' },
        { id: 'lotus-lineage-native-transactions', date: 'Lotus development', title: 'Lotus redesigns the transaction itself',
          summary: 'The format gives the core transaction an ID and the full record a separate hash. It commits to inputs and outputs in trees. A coin can offer several spending paths, and a single path can require multiple conditions. Independent spends give the node work it can check in parallel.',
          source: '/developers/specs/decisions/encoding-and-signatures/' },
        { id: 'lotus-lineage-native-vm', date: 'Lotus development', title: 'Lotus gives spending rules their own virtual machine',
          summary: 'The new VM evaluates the program that decides whether a coin can move. It uses two’s-complement numbers and structured control flow. A script can inspect parts of the transaction and constrain the new outputs, for example to require a payment to a particular recipient.',
          source: '/developers/specs/decisions/vm-semantics/' },
      ],
    },
  },
  {
    id: 'bitcoin-fog-appeal',
    label: 'Bitcoin Fog judgment upheld on appeal',
    title: 'A federal appeals court upholds the Bitcoin Fog conviction and sentence',
    date: 'September 25, 2026',
    paragraphs: [
      'The D.C. Circuit upheld Roman Sterlingov’s convictions and prison sentence. It rejected objections to the admission of blockchain analysis in this trial, where the government had also relied on records from exchanges and other evidence.',
    ],
    sources: [
      ['The D.C. Circuit’s opinion in United States v. Sterlingov', 'https://media.cadc.uscourts.gov/opinions/docs/2026/09/24-3161-2194974.pdf'],
    ],
  },
  {
    id: 'money-that-serves-people',
    previousId: 'melchizedek',
    label: 'Money that serves people',
    title: 'Money should serve people',
    date: 'Today',
    paragraphs: [
      'Lotus began with its own first block so people could choose to use money with different rules. Under the new design, coins come into circulation as mining rewards. Nobody has to borrow those coins into existence. Every computer running Lotus can check how much the rules allow miners to create.',
      'Steadier buying power is the goal. What a day’s pay will buy still depends on how many coins are in circulation and what people are willing to accept for them. A roofer can fix a neighbor’s home, get paid, and spend that money at the market. The roof and the groceries are what the money is for.',
    ],
    sources: [
      ['Why Lotus and how it works', '/why-lotus/'],
      ['The Lotus issuance rules', '/developers/specs/consensus/'],
    ],
  },
]

export const illustrations = {
  'satoshi-napster': { kind: 'branch', labels: ['Two ways to share a file', 'Napster needs a central service', 'Peers connect directly'] },
  'satoshi-investment-pitch': { kind: 'paper', labels: ['Email to Martti Malmi', 'Remove the investment pitch'] },
  'satoshi-on-anonymity': { kind: 'exchange', labels: ['Public payment', 'An address is linked to a name', 'Past payments can be traced'] },
  'satoshi-on-mining-energy': { kind: 'exchange', labels: ['Electricity', 'Mining secures the record', 'People can exchange value'] },
  'satoshi-grey-metal': { kind: 'exchange', labels: ['A piece of grey metal', 'Send it over a wire', 'Someone else accepts it'] },
  'maxwell-questions-wright': { kind: 'paper', labels: ['December 2015 · PGP keys', 'Does the date fit the evidence?'] },
  'ethereum-rollup-roadmap': { kind: 'exchange', labels: ['Rollups process transactions', 'Bundle the data', 'Ethereum records the batch'] },
  'ethereum-beacon-chain': { kind: 'branch', labels: ['Ethereum in December 2020', 'Mining secures existing accounts', 'Beacon Chain runs alongside it'] },
  'ethereum-dencun': { kind: 'exchange', labels: ['One batch of transactions', 'A temporary data blob', 'Ethereum makes it available'] },
  'satoshi-on-trust': { kind: 'paper', labels: ["P2P Foundation · February 2009", "How much trust should money require?"] },
  'satoshi-snack-machine': { kind: 'exchange', labels: ["Pay a vending machine", "It sees the payment", "When does it release the snack?"] },
  'bytemaster-vs-satoshi': { kind: 'branch', labels: ["How do we pay in seconds?", "Listen for a competing payment", "Settle through trusted bit-banks"] },
  'namecoin-announcement': { kind: 'exchange', labels: ["Bitcoin source code", "Namecoin’s own ledger", "Register a name"] },
  'litecoin-launch': { kind: 'paper', labels: ["Charlie Lee · October 2011", "Litecoin starts its own chain"] },
  'ripple-labs-name': { kind: 'exchange', labels: ["RipplePay · personal IOUs", "The Ripple name", "XRP Ledger · native asset"] },
  'bitshares-launch': { kind: 'exchange', labels: ["Place a trade", "Elected producers record it", "The ledger settles it"] },
  'asicboost-debate': { kind: 'exchange', labels: ["Mining chip", "Reuses part of the work", "Lower cost per attempt"] },
  'dragons-den': { kind: 'paper', labels: ["Bram Cohen’s presentation", "#dragonsden appears on screen"] },
  'coinbase-adds-litecoin': { kind: 'exchange', labels: ["Litecoin", "Coinbase adds it to the app", "Retail customers can buy it"] },
  'genesis-block-bch': { kind: 'paper', labels: ["Bitcoin Cash block 478,561", "269–273 Hennessy Road, Wan Chai"] },
  'genesis-block-opens': { kind: 'city', image: 'hong-kong', caption: 'Victoria Harbour · skyline illustration' },
  'coinex-bch-markets': { kind: 'exchange', labels: ["BTC, ETH or LTC", "CoinEx BCH markets", "Trade in or out of BCH"] },
  'cftc-coinbase-litecoin': { kind: 'paper', labels: ["CFTC · March 2021", "The same trader on both sides"] },
  'nostr-first-description': { kind: 'branch', labels: ["Sign a post with your key", "Send to one relay", "Send to another relay"] },
  'dorsey-funds-nostr': { kind: 'exchange', labels: ["Jack Dorsey", "About 14 BTC", "Nostr grants and bounties"] },
  'dorsey-opensats': { kind: 'exchange', labels: ["#startsmall", "OpenSats", "Grants for public software"] },
  'blockstream-seed': { kind: 'paper', labels: ['November 2014 seed round', '$21 million'] },
  'blockstream-core-maintainers': { kind: 'paper', labels: ['Early 2015 · Bitcoin Core', '2 of 5 had ties to Blockstream'] },
  'blockstream-series-a': { kind: 'paper', labels: ['February 2016 Series A', '$55 million'] },
  'extension-blocks-2017': { kind: 'branch', labels: ['Regular Bitcoin blocks', 'What older nodes check', 'Extra blocks for upgraded nodes'] },
  'bitcoin-abc-early-work': { kind: 'paper', labels: ['Early 2017', 'Adjustable Blocksize Cap'] },
  'bitcoin-abc-first-release': { kind: 'paper', labels: ['July 1, 2017', 'Independently matched checksums'] },
  'bitconnect-shutdown': { kind: 'exchange', labels: ['Bitcoin paid in', 'Lending program shuts', 'BitConnect coin credited'] },
  'onecoin-charges': { kind: 'exchange', labels: ['Buyer pays in', 'Company sets price', 'Balance on a company dashboard'] },
  'satoshis-vision-tokyo': { kind: 'paper', labels: ['Satoshi’s Vision · Tokyo', 'Blocks, wallets and checkout'] },
  'coingeek-hong-kong': { kind: 'city', image: 'hong-kong', caption: 'Victoria Harbour, Hong Kong · skyline illustration' },
  'bch-funding-hong-kong': { kind: 'exchange', labels: ['Mining rewards', 'A share for development?', 'Who decides what to fund?'] },
  'bch-bangkok-meeting': { kind: 'branch', labels: ['Bangkok · one network', 'Bitcoin ABC upgrade', 'Bitcoin SV proposal'] },
  "satoshi-block-size": { kind: "exchange", labels: ["1 MB blocks", "Upgrade in advance", "New limit at an agreed block"] },
  "satoshidice-launch": { kind: "exchange", labels: ["Player’s wallet", "A payment places a bet", "The game can pay back"] },
  "satoshidice-sold": { kind: "exchange", labels: ["A Bitcoin business", "126,315 BTC", "Sale announced"] },
  "blocks-fill-in-bursts": { kind: "exchange", labels: ["Payments keep coming", "A long gap between blocks", "The next block can fill"] },
  "hearn-leaves-bitcoin": { kind: "paper", labels: ["The resolution of the Bitcoin experiment", "Mike Hearn leaves"] },
  "steam-accepts-bitcoin": { kind: "exchange", labels: ["Bitcoin wallet", "BitPay checkout", "Steam balance"] },
  "steam-drops-bitcoin": { kind: "exchange", labels: ["Buyer sends BTC", "Quote expires in transit", "Another fee to fix it"] },
  "stripe-winds-down-bitcoin": { kind: "exchange", labels: ["Businesses offer BTC", "Stripe winds down support", "Checkout option goes away"] },
  "bitcoin-cash-city": { kind: "exchange", labels: ["Local wallet", "A purchase in town", "Participating merchant"] },
  "bitcoin-cash-city-return": { kind: "exchange", labels: ["A shop takes BCH", "The exchange rate changes", "Bills still come due"] },
  'ethereum-london': {
    kind: 'fee-split', label: 'Ethereum transaction fee',
    paths: [['Base fee', 'Removed from circulation'], ['Optional tip', 'Paid to the miner']],
    caption: 'This fee split took effect at Ethereum block 12,965,000.',
  },
  'bitcoin-overflow': {
    kind: 'overflow-fork', parent: 'Shared block 74,637', split: 'Two blocks at height 74,638',
    paths: [
      { label: 'Before the fix', detail: '184 billion BTC created', outcome: 'Left behind' },
      { label: 'After the fix', detail: 'Inflated transaction gone', outcome: 'Bitcoin continues' },
    ],
    caption: 'Both branches grew. The corrected chain overtook the earlier one.',
  },
  'bitcoin-android-wallet': { kind: 'paper', labels: ['Android · March 2011', 'Scan to pay'],
    caption: 'The first version was an experiment on Bitcoin’s test network.' },
  'vancouver-bitcoin-atm': { kind: 'transfer', labels: ['Canadian cash', 'BTC', 'Your wallet'],
    caption: 'Customers could exchange cash for bitcoin at Waves Coffee House.' },
  'overstock-bitcoin': { kind: 'exchange', labels: ['Shopper pays BTC', 'Coinbase checkout', 'Retailer can take USD'],
    caption: 'At checkout, the shopper’s currency and the store’s currency could differ.' },
  'chivo-after-the-bonus': { kind: 'adoption',
    caption: 'About one in five Salvadoran adults kept using Chivo after spending the bonus. Chivo also handled dollar payments.' },
  'terrausd-run': {
    kind: 'redemption-run', steps: ['Swap TerraUSD', 'Terra issues Luna', 'Luna sells for less'],
    caption: 'This was one way out. As Luna’s price fell, each swap created more Luna, adding to the selling pressure.',
  },
  'blockstream-satellite': { kind: 'transfer', labels: ['Satellite', 'Blocks', 'Receiver'],
    caption: 'A dish could pick up Bitcoin blocks without a terrestrial internet connection.' },
  'bitcoin-first-inscription': { kind: 'paper', labels: ['Bitcoin block 767,430', 'Image file · 793 bytes'],
    caption: 'The first mainnet Ordinals inscription was a PNG.' },
  'helix-charges': { kind: 'paper', labels: ['Federal charges · February 2020', 'Helix and Larry Dean Harmon'],
    caption: 'Prosecutors accused Harmon of running the paid bitcoin mixer.' },
  'bitcoin-fog-arrest': { kind: 'paper', labels: ['Los Angeles · April 2021', 'Roman Sterlingov arrested'],
    caption: 'Federal agents arrested Sterlingov at Los Angeles International Airport.' },
  'pertsev-arrest': { kind: 'paper', labels: ['Amsterdam · August 2022', 'Alexey Pertsev arrested'],
    caption: 'The Dutch investigators announced the arrest two days later.' },
  'chipmixer-seizure': { kind: 'exchange', labels: ['Germany', 'ChipMixer seized', 'United States'],
    caption: 'Germany seized the servers. U.S. authorities seized two domains.' },
  'storm-semenov-charges': { kind: 'ballot', label: 'U.S. federal charges', names: ['Roman Storm · arrested', 'Roman Semenov · at large at announcement'],
    caption: 'Prosecutors charged two founders when they unsealed the indictment.' },
  'samourai-arrests': { kind: 'ballot', label: 'Samourai Wallet arrests', names: ['Pennsylvania · Rodriguez', 'Portugal · Hill'],
    caption: 'Authorities detained the two co-founders in different countries.' },
  'pertsev-sentencing': { kind: 'paper', labels: ['Dutch district court · May 2024', 'Five years, four months'],
    caption: 'Pertsev appealed the judgment.' },
  'bitcoin-fog-sentencing': { kind: 'paper', labels: ['Federal court · November 2024', '150 months'],
    caption: 'A judge sentenced Sterlingov after a jury convicted him on four counts.' },
  'helix-sentencing': { kind: 'paper', labels: ['Federal court · November 2024', 'Three years'],
    caption: 'Harmon had pleaded guilty to a money laundering conspiracy.' },
  'bitcoin-fog-appeal': { kind: 'paper', labels: ['D.C. Circuit · No. 24-3161', 'Judgment affirmed'],
    caption: 'The appeals court upheld the convictions and sentence.' },
  'vitalik-proposes-ethereum': {
    kind: 'portrait', image: 'vitalik-buterin', name: 'Vitalik Buterin at TechCrunch Disrupt London, 2015',
    credit: ['John Phillips for TechCrunch', 'https://commons.wikimedia.org/wiki/File:Vitalik_Buterin_TechCrunch_London_2015.jpg', 'CC BY 2.0', 'https://creativecommons.org/licenses/by/2.0/'],
  },
  'ethereum-frontier': {
    kind: 'paper', labels: ['Frontier · Block 0', 'Ethereum goes live'],
    caption: 'The first block started Ethereum’s own ledger.',
  },
  'ethereum-dao-drain': {
    kind: 'transfer', labels: ['The DAO', '3.6M ETH', 'Separate fund'],
    caption: 'A flaw in The DAO’s program let ether flow out of the shared fund.',
  },
  'ethereum-dao-fork': {
    kind: 'branch', labels: ['Shared Ethereum history', 'Recovery rules', 'Previous rules'],
    caption: 'The recovery upgrade split the ledger. Both sides continued making blocks.',
  },
  'uniswap-launch': {
    kind: 'exchange', labels: ['One token in', 'Shared pool', 'Another token out'],
    caption: 'The program calculated the price from the assets in the pool.',
  },
  'tornado-cash-launch': {
    kind: 'pool',
    caption: 'Deposits and withdrawals were public. The program checked a withdrawal without asking which deposit it came from.',
  },
  'tornado-cash-sanctions': {
    kind: 'paper', labels: ['U.S. Treasury · August 2022', 'Addresses added to the sanctions list'],
    caption: 'Treasury listed contract addresses alongside the service.',
  },
  'ethereum-merge': {
    kind: 'transfer', labels: ['Mining', 'Ledger', 'Staking'],
    caption: 'Ethereum changed how blocks were produced. The transaction history continued.',
  },
  'tornado-cash-appeal': {
    kind: 'paper', labels: ['Fifth Circuit · No. 23-50669', 'Van Loon v. Treasury'],
    caption: 'The judges ruled on Treasury’s authority over immutable programs.',
  },
  'tornado-cash-delisting': {
    kind: 'paper', labels: ['U.S. Treasury · March 2025', 'Tornado Cash removed from the list'],
    caption: 'Treasury announced the delisting in March 2025.',
  },
  'tornado-cash-verdict': {
    kind: 'ballot', names: ['1 guilty count', '2 unresolved counts'],
    label: 'Jury verdict',
    caption: 'The federal jury reached agreement on one of the three counts.',
  },
  'the-handoff': {
    kind: 'portrait', image: 'gavin-andresen', name: 'Gavin Andresen',
    credit: ['Stephen McCarthy / SPORTSFILE / Web Summit', 'https://commons.wikimedia.org/wiki/File:Gavin_Andresen_at_2014_Web_Summit.jpg', 'CC BY 2.0', 'https://creativecommons.org/licenses/by/2.0/'],
  },
  'who-pays': {
    kind: 'portrait', image: 'adam-back', name: 'Adam Back',
    credit: ['Joi Ito', 'https://commons.wikimedia.org/wiki/File:Adam_Back_2014.jpg', 'CC BY 2.0', 'https://creativecommons.org/licenses/by/2.0/'],
  },
  'ver-backs-bitcoin-cash': {
    kind: 'portrait', image: 'roger-ver', name: 'Roger Ver',
    credit: ['Roger Ver', 'https://commons.wikimedia.org/wiki/File:Roger_Ver.jpg', 'CC BY-SA 4.0', 'https://creativecommons.org/licenses/by-sa/4.0/'],
  },
  'hong-kong-roundtable': {
    kind: 'city', image: 'hong-kong', caption: 'Victoria Harbour, Hong Kong · skyline illustration',
  },
  'new-york-agreement': {
    kind: 'city', image: 'new-york', caption: 'Brooklyn Bridge and Lower Manhattan · skyline illustration',
  },
  'the-paper': {
    kind: 'paper', labels: ['October 31, 2008', 'Peer-to-Peer Electronic Cash'],
    caption: 'Satoshi’s proposal put the payment directly between two people.',
  },
  'first-bitcoin-payment': {
    kind: 'transfer', labels: ['Satoshi', '10 BTC', 'Hal Finney'],
    caption: 'Satoshi sent Hal Finney ten bitcoin in the first known person-to-person transfer.',
  },
  'bitcoin-foundation': {
    kind: 'exchange', labels: ['Member dues', 'The Foundation', 'Developer salaries'],
    caption: 'The Foundation collected dues and used its budget to pay for work on Bitcoin.',
  },
  'foundation-board-election': {
    kind: 'ballot', names: ['Bobby Lee', 'Brock Pierce'],
    caption: 'Two open industry seats. Two winners in the runoff.',
  },
  'rise-of-bitcoin-premiere': {
    kind: 'paper', labels: ['Tribeca · April 23, 2014', 'The Rise and Rise of Bitcoin'],
    caption: 'Nicholas Mross’s documentary had its world premiere in New York.',
  },
  'tether-on-omni': {
    kind: 'transfer', labels: ['Exchange A', 'USDT', 'Exchange B'],
    caption: 'Traders could move a dollar-denominated token between exchanges over Bitcoin.',
  },
  'bitcoin-pizza': {
    kind: 'pizza', labels: ['10,000 BTC', 'Two pizzas'],
    caption: 'Laszlo Hanyecz paid 10,000 bitcoin for two pizzas in May 2010.',
  },
  'bitcoin-cash': {
    kind: 'branch', labels: ['Shared Bitcoin ledger', 'Bitcoin', 'Bitcoin Cash'],
    caption: 'Both ledgers carry the same history up to the split. From there, they record different blocks.',
  },
  'segwit2x': {
    kind: 'exchange', labels: ['SegWit live', '2017 plan', '2 MB shelved'],
    caption: 'One half of the deal took effect. The planned increase to two megabytes was suspended.',
  },
  'coinbase-lists-bitcoin-cash': {
    kind: 'clock', labels: ['2:40', 'BCH–USD trading on launch night'],
    caption: 'Coinbase halted the new BCH–USD market after 160 seconds of matching.',
  },
  'bitcoin-sv': {
    kind: 'branch', labels: ['Shared Bitcoin Cash ledger', 'Bitcoin Cash', 'Bitcoin SV'],
    caption: 'Bitcoin Cash and Bitcoin SV continued from a shared transaction history.',
  },
  'stamp': {
    kind: 'transfer', labels: ['Sender', 'Stamp', 'Recipient'],
    caption: 'A sender attached a small payment to an encrypted message.',
  },
  'lotus-v2': {
    kind: 'reward', labels: ['Early', '', '', '', 'Later'], heights: [1, .73, .54, .43, .38],
    caption: 'The early mining bonus tapers. Ongoing issuance still responds to mining work. This sketch shows the design, without a numeric scale.',
  },
}

const milestoneVisuals = {
  'bank-of-england-treasury-overdraft': { kind: 'paper', labels: ['Bank of England → HM Treasury', 'Temporary overdraft extension'] },
  'fed-pandemic-lending': { kind: 'paper', labels: ['Federal Reserve · April 9, 2020', 'Up to $2.3 trillion in loans'] },
  'bitcoin-halving-headline-2020': { kind: 'paper', labels: ['Block 629,999 · May 11, 2020', 'One last block at 12.5 BTC'] },
  'bitcoin-genesis': {
    kind: 'paper', labels: ['Bitcoin block zero', 'The Times · January 3, 2009'],
    caption: 'A newspaper headline is recorded inside Bitcoin’s first block.',
  },
  'bitcoin-first-release': {
    kind: 'paper', labels: ['Bitcoin v0.1', 'Source code and first download'],
    caption: 'The mailing-list announcement invited people to run Bitcoin.',
  },
  'mt-gox': {
    kind: 'exchange', labels: ['Exchange balance', 'Withdrawals stop', 'Bitcoin wallet'],
    caption: 'A balance on the exchange depended on Mt. Gox honoring withdrawals.',
  },
  'cftc-tether-order': {
    kind: 'paper', labels: ['CFTC reserve findings', '27.6% of sampled days'],
    caption: 'Tether held sufficient fiat reserves in its accounts on 27.6% of days in the period the CFTC sampled.',
  },
  'ftx-collapse': {
    kind: 'exchange', labels: ['Customer deposits', 'Funds diverted to', 'Alameda Research'],
    caption: 'Customers saw account balances while their funds were used elsewhere.',
  },
}

const sceneMotifs = {
  'andresen-faucet': ['money', 'Five bitcoin, free'],
  'wikileaks-debate': ['record', 'A donation without a bank'],
  'gavin-cia-talk': ['people', 'Gavin Andresen at Langley'],
  'first-halving': ['money', '50 BTC → 25 BTC'],
  'the-night-bitcoin-split': ['network', 'Two clients, two histories'],
  'fincen-guidance': ['case', 'User · exchanger · administrator'],
  'winklevoss-trust': ['money', 'Bitcoin in a brokerage account'],
  'silk-road': ['case', 'Silk Road goes offline'],
  'bitcoin-senate-hearing': ['people', 'Beyond Silk Road'],
  'the-next-maintainer': ['people', 'Gavin Andresen → Wladimir van der Laan'],
  'foundation-member-resignations': ['record', 'Members post their resignations'],
  'ito-funding-email': ['record', 'The April 25 email'],
  'voorhees-sec-settlement': ['case', 'Shares sold for bitcoin'],
  'bitinstant-sentencing': ['case', 'Faiella · Shrem · BitInstant'],
  'bitcoin-core-mit': ['people', 'Andresen · van der Laan · Fields'],
  'bitcoin-xt': ['network', '1 MB → 8 MB proposed'],
  'the-bitlicense': ['case', 'A license for doing business in New York'],
  'the-forums-split': ['people', 'r/bitcoin · r/btc'],
  'the-other-roadmap': ['network', 'SegWit + payment channels'],
  'three-big-block-plans': ['network', 'XT · Classic · Unlimited'],
  'gavin-loses-access': ['record', 'Repository access revoked'],
  'bitcoin-development-grant': ['money', '$1.2 million announced'],
  'unlimited-under-pressure': ['network', 'Rejected block · later node outages'],
  'ico-boom': ['money', 'New tokens raise funds'],
  'ellithorpe-visits-chancellor': ['people', 'Ellithorpe asks Chancellor to help ABC'],
  'august-deadline': ['record', 'August 1 · users enforce a deadline'],
  'calvin-ayre-coingeek': ['record', 'Bodog → CoinGeek'],
  'segwit-activates': ['network', 'Block 481,824'],
  'inside-abc': ['record', 'Seeder fix → automated builds'],
  'bch-november-volume': ['money', '$5.14B BCH · $4.91B BTC'],
  'fixing-the-block-clock': ['network', 'Compare three ways to set mining difficulty'],
  cashaddr: ['record', 'bitcoincash:'],
  'jason-cox-joins-abc': ['record', 'Cox reviews the opcode tests'],
  'a-letter-before-the-upgrade': ['record', 'Agree on the rules before release day'],
  'lightning-mainnet-beta': ['network', 'Repeat payments, settle later'],
  'may-2018-opcodes': ['network', '32 MB · nine restored instructions'],
  'the-avalanche-paper': ['network', 'Ask a few peers. Repeat.'],
  'the-order-of-payments': ['network', 'Sort payments before checking them'],
  'the-bu-compromise': ['network', 'One client, a choice of rules'],
  'the-antitrust-suit': ['case', 'United American Corp. v. Bitmain and others'],
  'chancellor-leaves-abc': ['record', 'Chancellor leaves Bitcoin ABC'],
  'future-of-bitcoin-meeting': ['people', 'ABC · Unlimited · BitPay'],
  'tether-new-york-investigation': ['case', 'New York asks about the reserves'],
  'may-2019-schnorr': ['network', 'New signatures · empty blocks'],
  'november-2019-schnorr': ['people', 'Several keys approve one spend'],
  'may-2020-funding-vote': ['money', 'Funding vote falls short'],
  'tether-and-the-2017-rally': ['money', 'Did token flows move the price?'],
  'paying-for-maintenance': ['network', '8% reward rule divides the chain'],
  'tesla-bitcoin': ['money', '$1.5 billion on Tesla’s books'],
  'tether-settlement': ['case', '$18.5 million settlement'],
  'tulip-trading': ['case', 'Who can move someone else’s coins?'],
  'beeple-auction': ['record', '5,000 images sold as one work'],
  ecash: ['money', 'BCHA becomes XEC'],
  'el-salvador-bitcoin-law': ['case', 'Bitcoin beside the U.S. dollar'],
  taproot: ['network', 'More ways to set spending conditions'],
  kleiman: ['case', 'A jury weighs a claim to early bitcoin'],
  'bitfinex-arrests': ['case', 'An old theft reaches federal court'],
  'avalanche-on-ecash': ['network', 'Mine a block · Poll peers'],
  'ecash-staking-rewards': ['money', '10% of the block reward at launch'],
  'ecash-preconsensus': ['network', 'Poll on the payment · Mine the block'],
  'keene-bitcoin-case': ['case', 'Bitcoin sales in Keene, New Hampshire'],
  'spot-bitcoin-funds': ['money', 'Fund shares at a stockbroker'],
  'goklu-localbitcoins': ['case', 'A cash trade in Queens'],
  'bitcoin-kiosks-new-york': ['money', '46 New York City kiosk locations'],
  'the-london-case': ['case', 'The High Court rules on Wright’s claim'],
  'stablecoin-law': ['case', 'Reserves + redemption'],
  'roger-ver-tax-agreement': ['case', 'Deferred prosecution agreement'],
  'samourai-sentencing': ['case', 'Five years · four years'],
  'money-that-serves-people': ['people', 'Money earned and passed on'],
}

export const chapterVisuals = {
  ...Object.fromEntries(Object.entries(sceneMotifs).map(([id, [motif, mark]]) => [id, { kind: 'motif', motif, mark }])),
  ...illustrations,
  ...milestoneVisuals,
}

export const historyStops = [
  { id: 'before-bitcoin', title: 'Before Bitcoin' },
  ...moneyHistory,
  ...chapters,
]

package domain

import (
	"sort"
	"strings"
	"unicode"
)

// SearchResult represents a single US equity/ETF match returned by /api/v1/search.
type SearchResult struct {
	Symbol       string   `json:"symbol"`
	Name         string   `json:"name"`
	CNName       string   `json:"cn_name,omitempty"`
	AssetType    string   `json:"asset_type"`
	Exchange     string   `json:"exchange,omitempty"`
	Source       string   `json:"source"`
	InPortfolio  bool     `json:"in_portfolio"`
	LastPrice    *float64 `json:"last_price,omitempty"`
	DayChangePct *float64 `json:"day_change_pct,omitempty"`
	Score        int      `json:"score"`
}

// CatalogEntry holds curated bilingual (Chinese + English + Pinyin + alias) metadata for US stocks & ETFs.
type CatalogEntry struct {
	Symbol    string
	CNName    string
	Name      string
	AssetType string
	Exchange  string
	Aliases   []string
}

var usCatalog = []CatalogEntry{
	// --- 中概股 / 热门中国概念美股 (Chinese ADRs) ---
	{Symbol: "IQ", CNName: "爱奇艺", Name: "iQIYI, Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"aiqiyi", "aqy", "iqiyi", "奇艺"}},
	{Symbol: "BABA", CNName: "阿里巴巴", Name: "Alibaba Group", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"alibaba", "albb", "阿里", "淘宝", "天猫"}},
	{Symbol: "PDD", CNName: "拼多多", Name: "PDD Holdings", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"pinduoduo", "pdd", "拼夕夕", "temu"}},
	{Symbol: "JD", CNName: "京东", Name: "JD.com, Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"jingdong", "jd"}},
	{Symbol: "BIDU", CNName: "百度", Name: "Baidu, Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"baidu", "bd"}},
	{Symbol: "BILI", CNName: "哔哩哔哩", Name: "Bilibili Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"bilibili", "blbl", "b站", "小破站", "哔哩"}},
	{Symbol: "NTES", CNName: "网易", Name: "NetEase, Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"wangyi", "wy", "netease"}},
	{Symbol: "NIO", CNName: "蔚来", Name: "NIO Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"weilai", "wl", "蔚来汽车"}},
	{Symbol: "LI", CNName: "理想汽车", Name: "Li Auto Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"lixiang", "lx", "理想", "liauto"}},
	{Symbol: "XPEV", CNName: "小鹏汽车", Name: "XPeng Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"xiaopeng", "xp", "小鹏", "xpeng"}},
	{Symbol: "ZK", CNName: "极氪", Name: "ZEEKR Intelligent", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"jike", "jk", "zeekr"}},
	{Symbol: "TCOM", CNName: "携程", Name: "Trip.com Group", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"xiecheng", "xc", "trip"}},
	{Symbol: "TME", CNName: "腾讯音乐", Name: "Tencent Music", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"tengxunyinyue", "txyy", "tencentmusic"}},
	{Symbol: "BEKE", CNName: "贝壳", Name: "KE Holdings", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"beike", "bk", "链家"}},
	{Symbol: "VIPS", CNName: "唯品会", Name: "Vipshop Holdings", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"weipinhui", "wph", "vipshop"}},
	{Symbol: "WB", CNName: "微博", Name: "Weibo Corporation", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"weibo", "wb", "新浪微博"}},
	{Symbol: "ZH", CNName: "知乎", Name: "Zhihu Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"zhihu", "zh"}},
	{Symbol: "FUTU", CNName: "富途控股", Name: "Futu Holdings", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"futu", "ft", "富途", "富途牛牛", "moomoo"}},
	{Symbol: "TIGR", CNName: "老虎证券", Name: "UP Fintech Holding", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"laohu", "lh", "老虎", "tiger"}},
	{Symbol: "EDU", CNName: "新东方", Name: "New Oriental Education", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"xindongfang", "xdf"}},
	{Symbol: "TAL", CNName: "好未来", Name: "TAL Education Group", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"haoweilai", "hwl", "学而思"}},
	{Symbol: "GOTU", CNName: "高途", Name: "Gaotu Techedu", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"gaotu", "gt"}},
	{Symbol: "MNSO", CNName: "名创优品", Name: "MINISO Group", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"mingchuangyoupin", "mcyp", "名创", "miniso"}},
	{Symbol: "BZ", CNName: "BOSS直聘", Name: "Kanzhun Limited", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"bosszhipin", "boss", "看准", "直聘"}},
	{Symbol: "YMM", CNName: "满帮", Name: "Full Truck Alliance", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"manbang", "mb", "运满满", "货车帮"}},
	{Symbol: "HTHT", CNName: "华住集团", Name: "H World Group", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"huazhu", "hz", "华住", "汉庭"}},
	{Symbol: "ATAT", CNName: "亚朵", Name: "Atour Lifestyle", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"yaduo", "yd", "atour"}},
	{Symbol: "YUMC", CNName: "百胜中国", Name: "Yum China Holdings", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"baisheng", "bszg", "肯德基", "必胜客"}},
	{Symbol: "QFIN", CNName: "奇富科技", Name: "Qifu Technology", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"qifu", "qf", "360数科"}},
	{Symbol: "FINV", CNName: "信也科技", Name: "FinVolution Group", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"xinye", "xy", "拍拍贷"}},
	{Symbol: "LU", CNName: "陆金所", Name: "Lufax Holding", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"lujinsuo", "ljs"}},
	{Symbol: "KC", CNName: "金山云", Name: "Kingsoft Cloud", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"jinshanyun", "jsy"}},
	{Symbol: "VNET", CNName: "世纪互联", Name: "VNET Group", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"shijihulian", "sjhl"}},
	{Symbol: "GDS", CNName: "万国数据", Name: "GDS Holdings", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"wanguoshuju", "wgsj"}},
	{Symbol: "HSAI", CNName: "禾赛科技", Name: "Hesai Group", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"hesai", "hs", "禾赛"}},
	{Symbol: "PONY", CNName: "小马智行", Name: "Pony AI Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"xiaomazhixing", "xmzx", "小马", "ponyai"}},
	{Symbol: "WRD", CNName: "文远知行", Name: "WeRide Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"wenyuanzhixing", "wyzx", "文远", "weride"}},
	{Symbol: "HUYA", CNName: "虎牙", Name: "HUYA Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"huya", "hy"}},
	{Symbol: "DOYU", CNName: "斗鱼", Name: "DouYu International", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"douyu", "dy"}},
	{Symbol: "MOMO", CNName: "挚文集团", Name: "Hello Group", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"momo", "陌陌", "探探", "zhiwen"}},
	{Symbol: "JOYY", CNName: "欢聚时代", Name: "JOYY Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"huanju", "hj", "yy"}},
	{Symbol: "SOHU", CNName: "搜狐", Name: "Sohu.com Limited", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"sohu", "sh"}},
	{Symbol: "XNET", CNName: "迅雷", Name: "Xunlei Limited", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"xunlei", "xl"}},
	{Symbol: "RLX", CNName: "雾芯科技", Name: "RLX Technology", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"wuxin", "wx", "悦刻"}},
	{Symbol: "DQ", CNName: "大全新能源", Name: "Daqo New Energy", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"daquan", "dq"}},
	{Symbol: "JKS", CNName: "晶科能源", Name: "JinkoSolar Holding", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"jingke", "jk"}},
	{Symbol: "ZTO", CNName: "中通快递", Name: "ZTO Express", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"zhongtong", "zt", "中通"}},
	{Symbol: "TUYA", CNName: "涂鸦智能", Name: "Tuya Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"tuya", "ty"}},
	{Symbol: "API", CNName: "声网", Name: "Agora, Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"shengwang", "sw", "agora"}},
	{Symbol: "DDL", CNName: "叮咚买菜", Name: "Dingdong (Cayman)", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"dingdong", "ddmc", "叮咚"}},
	{Symbol: "EH", CNName: "亿航智能", Name: "EHang Holdings", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"yihang", "yh", "亿航"}},
	{Symbol: "ONC", CNName: "百济神州", Name: "BeOne Medicines Ltd.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"baijishenzhou", "bjsz", "百济", "bgne", "beigene", "beone"}},
	{Symbol: "ZLAB", CNName: "再鼎医药", Name: "Zai Lab Limited", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"zaiding", "zd"}},
	{Symbol: "TSM", CNName: "台积电", Name: "Taiwan Semiconductor (TSMC)", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"taijidian", "tjd", "tsmc"}},
	{Symbol: "SE", CNName: "冬海集团", Name: "Sea Limited", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"donghai", "dh", "sea", "shopee", "虾皮"}},
	{Symbol: "GRAB", CNName: "Grab", Name: "Grab Holdings", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"grab"}},
	{Symbol: "ASML", CNName: "阿斯麦", Name: "ASML Holding", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"asimai", "asm", "光刻机"}},

	// --- 美股科技 / AI / 半导体 / 软件 ---
	{Symbol: "NVDA", CNName: "英伟达", Name: "NVIDIA Corporation", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"yingweida", "ywd", "nvidia", "老黄"}},
	{Symbol: "AAPL", CNName: "苹果", Name: "Apple Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"pingguo", "pg", "apple"}},
	{Symbol: "MSFT", CNName: "微软", Name: "Microsoft Corporation", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"weiruan", "wr", "microsoft"}},
	{Symbol: "GOOGL", CNName: "谷歌A", Name: "Alphabet Inc. Class A", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"guge", "gg", "谷歌", "google", "alphabet"}},
	{Symbol: "GOOG", CNName: "谷歌C", Name: "Alphabet Inc. Class C", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"guge", "gg", "谷歌", "google", "alphabet"}},
	{Symbol: "AMZN", CNName: "亚马逊", Name: "Amazon.com, Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"yamaxun", "ymx", "amazon"}},
	{Symbol: "META", CNName: "Meta / 脸书", Name: "Meta Platforms, Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"lianshu", "facebook", "fb", "元宇宙", "脸书"}},
	{Symbol: "TSLA", CNName: "特斯拉", Name: "Tesla, Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"tesila", "tsl", "tesla", "马斯克"}},
	{Symbol: "AMD", CNName: "超威半导体", Name: "Advanced Micro Devices", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"chaowei", "cw", "超威", "苏妈"}},
	{Symbol: "AVGO", CNName: "博通", Name: "Broadcom Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"botong", "bt", "broadcom"}},
	{Symbol: "INTC", CNName: "英特尔", Name: "Intel Corporation", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"yingteer", "yte", "intel"}},
	{Symbol: "QCOM", CNName: "高通", Name: "Qualcomm Incorporated", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"gaotong", "gt", "qualcomm"}},
	{Symbol: "MU", CNName: "美光科技", Name: "Micron Technology", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"meiguang", "mg", "美光", "micron"}},
	{Symbol: "SNDK", CNName: "闪迪", Name: "SanDisk Corporation", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"shandi", "sd", "sandisk", "闪迪"}},
	{Symbol: "WDC", CNName: "西部数据", Name: "Western Digital Corp.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"xibushuju", "xbsj", "西数", "westerndigital"}},
	{Symbol: "STX", CNName: "希捷科技", Name: "Seagate Technology", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"xijie", "xj", "希捷", "seagate"}},
	{Symbol: "ON", CNName: "安森美", Name: "ON Semiconductor", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"ansenmei", "asm", "onsemi"}},
	{Symbol: "NXPI", CNName: "恩智浦", Name: "NXP Semiconductors", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"enzhipu", "ezp", "nxp"}},
	{Symbol: "ADI", CNName: "亚德诺", Name: "Analog Devices, Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"yadenuo", "ydn", "analog"}},
	{Symbol: "MCHP", CNName: "微芯科技", Name: "Microchip Technology", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"weixin", "microchip"}},
	{Symbol: "MPWR", CNName: "芯源系统", Name: "Monolithic Power Systems", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"xinyuan", "mps"}},
	{Symbol: "TER", CNName: "泰瑞达", Name: "Teradyne, Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"tairuida", "teradyne"}},
	{Symbol: "ARM", CNName: "Arm 控股", Name: "Arm Holdings plc", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"arm", "安谋"}},
	{Symbol: "SMCI", CNName: "超微电脑", Name: "Super Micro Computer", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"chaoweidiannao", "cwdn", "超微"}},
	{Symbol: "MRVL", CNName: "迈威尔科技", Name: "Marvell Technology", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"maiweier", "mwe", "marvell"}},
	{Symbol: "TXN", CNName: "德州仪器", Name: "Texas Instruments", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"dezhouyiqi", "dzyq"}},
	{Symbol: "AMAT", CNName: "应用材料", Name: "Applied Materials", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"yingyongcailiao", "yycl"}},
	{Symbol: "LRCX", CNName: "泛林集团", Name: "Lam Research", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"fanlin", "fl", "lam"}},
	{Symbol: "KLAC", CNName: "科磊", Name: "KLA Corporation", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"kelei", "kl"}},
	{Symbol: "SNPS", CNName: "新思科技", Name: "Synopsys, Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"xinsi", "xs", "synopsys"}},
	{Symbol: "CDNS", CNName: "铿腾电子", Name: "Cadence Design Systems", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"kengteng", "cadence"}},
	{Symbol: "ORCL", CNName: "甲骨文", Name: "Oracle Corporation", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"jiaguwen", "jgw", "oracle"}},
	{Symbol: "CRM", CNName: "赛富时", Name: "Salesforce, Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"saifushi", "sfs", "salesforce"}},
	{Symbol: "ADBE", CNName: "奥多比", Name: "Adobe Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"aoduobi", "adb", "adobe"}},
	{Symbol: "NOW", CNName: "ServiceNow", Name: "ServiceNow, Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"servicenow"}},
	{Symbol: "PLTR", CNName: "帕兰提尔", Name: "Palantir Technologies", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"palantir", "pltr", "帕兰"}},
	{Symbol: "SNOW", CNName: "Snowflake", Name: "Snowflake Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"snowflake", "雪花"}},
	{Symbol: "DDOG", CNName: "Datadog", Name: "Datadog, Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"datadog"}},
	{Symbol: "CRWD", CNName: "CrowdStrike", Name: "CrowdStrike Holdings", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"crowdstrike", "网安"}},
	{Symbol: "PANW", CNName: "派拓网络", Name: "Palo Alto Networks", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"paituo", "paloalto"}},
	{Symbol: "NET", CNName: "Cloudflare", Name: "Cloudflare, Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"cloudflare", "cf"}},
	{Symbol: "SHOP", CNName: "Shopify", Name: "Shopify Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"shopify"}},
	{Symbol: "APP", CNName: "AppLovin", Name: "AppLovin Corporation", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"applovin"}},
	{Symbol: "IBM", CNName: "IBM", Name: "International Business Machines", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"ibm", "蓝色巨人"}},
	{Symbol: "CSCO", CNName: "思科", Name: "Cisco Systems", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"sike", "sk", "cisco"}},
	{Symbol: "DELL", CNName: "戴尔科技", Name: "Dell Technologies", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"daier", "de", "戴尔", "dell"}},
	{Symbol: "ANET", CNName: "Arista Networks", Name: "Arista Networks, Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"arista"}},
	{Symbol: "RDDT", CNName: "Reddit", Name: "Reddit, Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"reddit", "红迪"}},
	{Symbol: "SPOT", CNName: "Spotify", Name: "Spotify Technology", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"spotify", "声破天"}},
	{Symbol: "NFLX", CNName: "奈飞", Name: "Netflix, Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"naifei", "nf", "网飞", "netflix"}},
	{Symbol: "UBER", CNName: "优步", Name: "Uber Technologies", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"youbu", "ub", "uber"}},
	{Symbol: "ABNB", CNName: "爱彼迎", Name: "Airbnb, Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"aibiying", "aby", "airbnb"}},
	{Symbol: "DASH", CNName: "DoorDash", Name: "DoorDash, Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"doordash"}},
	{Symbol: "RBLX", CNName: "罗布乐思", Name: "Roblox Corporation", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"roblox", "luobulesi"}},
	{Symbol: "TTD", CNName: "The Trade Desk", Name: "The Trade Desk, Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"tradedesk"}},
	{Symbol: "SNAP", CNName: "Snap", Name: "Snap Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"snap", "snapchat"}},
	{Symbol: "ZM", CNName: "Zoom", Name: "Zoom Communications", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"zoom"}},

	// --- 金融 / 加密 / 支付 ---
	{Symbol: "COIN", CNName: "Coinbase", Name: "Coinbase Global, Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"coinbase", "加密货币"}},
	{Symbol: "MSTR", CNName: "微策略", Name: "Strategy Inc (MicroStrategy)", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"weicelue", "wcl", "microstrategy", "strategy"}},
	{Symbol: "HOOD", CNName: "罗宾汉", Name: "Robinhood Markets", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"luobinhan", "lbh", "robinhood"}},
	{Symbol: "SOFI", CNName: "SoFi", Name: "SoFi Technologies", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"sofi"}},
	{Symbol: "XYZ", CNName: "Block (Square)", Name: "Block, Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"block", "square", "sq"}},
	{Symbol: "PYPL", CNName: "贝宝", Name: "PayPal Holdings", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"beibao", "bb", "paypal"}},
	{Symbol: "V", CNName: "维萨", Name: "Visa Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"weisa", "visa"}},
	{Symbol: "MA", CNName: "万事达", Name: "Mastercard Incorporated", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"wanshida", "wsd", "mastercard"}},
	{Symbol: "AXP", CNName: "美国运通", Name: "American Express", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"yuntong", "amex", "运通"}},
	{Symbol: "BRK.B", CNName: "伯克希尔B", Name: "Berkshire Hathaway B", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"bokexier", "bkxe", "巴菲特", "berkshire", "brkb"}},
	{Symbol: "JPM", CNName: "摩根大通", Name: "JPMorgan Chase & Co.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"mogendatong", "mgdt", "小摩", "jpmorgan"}},
	{Symbol: "BAC", CNName: "美国银行", Name: "Bank of America", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"meiguoyinhang", "mgyh", "美银"}},
	{Symbol: "WFC", CNName: "富国银行", Name: "Wells Fargo & Company", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"fuguoyinhang", "fgyh", "富国"}},
	{Symbol: "GS", CNName: "高盛", Name: "Goldman Sachs Group", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"gaosheng", "gs", "goldman"}},
	{Symbol: "MS", CNName: "摩根士丹利", Name: "Morgan Stanley", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"damo", "大摩", "morgan"}},
	{Symbol: "C", CNName: "花旗集团", Name: "Citigroup Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"huaqi", "hq", "citi", "花旗"}},
	{Symbol: "SCHW", CNName: "嘉信理财", Name: "The Charles Schwab Corp", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"jiaxin", "jx", "schwab", "嘉信"}},
	{Symbol: "IBKR", CNName: "盈透证券", Name: "Interactive Brokers", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"yingtou", "yt", "盈透"}},
	{Symbol: "BLK", CNName: "贝莱德", Name: "BlackRock, Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"beilaide", "bld", "blackrock"}},
	{Symbol: "BX", CNName: "黑石", Name: "Blackstone Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"heishi", "hs", "blackstone"}},

	// --- 消费 / 医药 / 能源 / 工业 ---
	{Symbol: "COST", CNName: "好市多 / 开市客", Name: "Costco Wholesale", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"haoshiduo", "kaishike", "hsd", "ksk", "costco"}},
	{Symbol: "WMT", CNName: "沃尔玛", Name: "Walmart Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"woerma", "wem", "walmart"}},
	{Symbol: "TGT", CNName: "塔吉特", Name: "Target Corporation", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"tajite", "tjt", "target"}},
	{Symbol: "HD", CNName: "家得宝", Name: "The Home Depot", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"jiadebao", "jdb", "homedepot"}},
	{Symbol: "MCD", CNName: "麦当劳", Name: "McDonald's Corporation", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"maidanglao", "mdl", "mcdonalds", "金拱门"}},
	{Symbol: "SBUX", CNName: "星巴克", Name: "Starbucks Corporation", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"xingbake", "xbk", "starbucks"}},
	{Symbol: "KO", CNName: "可口可乐", Name: "The Coca-Cola Company", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"kekoukele", "kkkl", "可乐", "cocacola"}},
	{Symbol: "PEP", CNName: "百事可乐", Name: "PepsiCo, Inc.", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"baishi", "bskl", "pepsi"}},
	{Symbol: "NKE", CNName: "耐克", Name: "NIKE, Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"naike", "nk", "nike"}},
	{Symbol: "LULU", CNName: "露露乐蒙", Name: "Lululemon Athletica", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"lulu", "lululemon", "露露"}},
	{Symbol: "DIS", CNName: "迪士尼", Name: "The Walt Disney Company", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"dishini", "dsn", "disney"}},
	{Symbol: "PG", CNName: "宝洁", Name: "Procter & Gamble", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"baojie", "bj"}},
	{Symbol: "LLY", CNName: "礼来", Name: "Eli Lilly and Company", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"lilai", "ll", "减肥药"}},
	{Symbol: "NVO", CNName: "诺和诺德", Name: "Novo Nordisk", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"nuohunuode", "nhnd", "诺和"}},
	{Symbol: "UNH", CNName: "联合健康", Name: "UnitedHealth Group", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"lianhejiankang", "lhjk"}},
	{Symbol: "JNJ", CNName: "强生", Name: "Johnson & Johnson", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"qiangsheng", "qs"}},
	{Symbol: "ABBV", CNName: "艾伯维", Name: "AbbVie Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"aibowei", "abw"}},
	{Symbol: "MRK", CNName: "默沙东", Name: "Merck & Co., Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"moshadong", "msd"}},
	{Symbol: "PFE", CNName: "辉瑞", Name: "Pfizer Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"huirui", "hr", "pfizer"}},
	{Symbol: "ISRG", CNName: "直觉外科", Name: "Intuitive Surgical", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"zhijuewaike", "达芬奇"}},
	{Symbol: "XOM", CNName: "埃克森美孚", Name: "Exxon Mobil", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"meifu", "aikesen", "exxon"}},
	{Symbol: "CVX", CNName: "雪佛龙", Name: "Chevron Corporation", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"xuefolong", "xfl", "chevron"}},
	{Symbol: "OXY", CNName: "西方石油", Name: "Occidental Petroleum", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"xifangshiyou", "xfsy"}},
	{Symbol: "BA", CNName: "波音", Name: "The Boeing Company", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"boyin", "by", "boeing"}},
	{Symbol: "CAT", CNName: "卡特彼勒", Name: "Caterpillar Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"katebile", "ktbl"}},
	{Symbol: "GE", CNName: "通用电气航空", Name: "GE Aerospace", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"tongyong", "ge"}},
	{Symbol: "LMT", CNName: "洛克希德马丁", Name: "Lockheed Martin", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"luokexide", "军工"}},
	{Symbol: "F", CNName: "福特汽车", Name: "Ford Motor Company", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"fute", "ft", "ford", "福特"}},
	{Symbol: "GM", CNName: "通用汽车", Name: "General Motors", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"tongyongqiche", "tyqc"}},
	{Symbol: "RIVN", CNName: "Rivian", Name: "Rivian Automotive", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"rivian"}},
	{Symbol: "VST", CNName: "Vistra 能源", Name: "Vistra Corp.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"vistra", "核电"}},
	{Symbol: "CEG", CNName: "星座能源", Name: "Constellation Energy", AssetType: "EQUITY", Exchange: "NASDAQ", Aliases: []string{"xingzuo", "核电"}},
	{Symbol: "OKLO", CNName: "Oklo 核电", Name: "Oklo Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"oklo", "核电"}},
	{Symbol: "O", CNName: "Realty Income", Name: "Realty Income Corp", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"realty", "月配息", "reits"}},
	{Symbol: "T", CNName: "AT&T", Name: "AT&T Inc.", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"att"}},
	{Symbol: "VZ", CNName: "威瑞森", Name: "Verizon Communications", AssetType: "EQUITY", Exchange: "NYSE", Aliases: []string{"weiruisen", "verizon"}},

	// --- 美股主流 ETF ---
	{Symbol: "VOO", CNName: "标普500 ETF (先锋)", Name: "Vanguard S&P 500 ETF", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"biaopu", "bp500", "sp500", "标普", "标普500", "先锋"}},
	{Symbol: "SPY", CNName: "标普500 ETF (SPDR)", Name: "SPDR S&P 500 ETF Trust", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"biaopu", "bp500", "sp500", "标普", "标普500"}},
	{Symbol: "IVV", CNName: "标普500 ETF (安硕)", Name: "iShares Core S&P 500 ETF", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"biaopu", "bp500", "sp500", "标普500"}},
	{Symbol: "QQQ", CNName: "纳指100 ETF", Name: "Invesco QQQ Trust", AssetType: "ETF", Exchange: "NASDAQ", Aliases: []string{"nazhi", "nz100", "nasdaq", "纳斯达克", "纳指", "纳指100"}},
	{Symbol: "QQQM", CNName: "纳指100 迷你 ETF", Name: "Invesco NASDAQ 100 ETF", AssetType: "ETF", Exchange: "NASDAQ", Aliases: []string{"nazhi", "nz100", "纳指100"}},
	{Symbol: "TQQQ", CNName: "三倍做多纳指 ETF", Name: "ProShares UltraPro QQQ", AssetType: "ETF", Exchange: "NASDAQ", Aliases: []string{"sanbeinazhi", "3倍纳指", "三倍纳指"}},
	{Symbol: "SQQQ", CNName: "三倍做空纳指 ETF", Name: "ProShares UltraPro Short QQQ", AssetType: "ETF", Exchange: "NASDAQ", Aliases: []string{"zuokongnazhi", "做空纳指", "三倍做空"}},
	{Symbol: "VTI", CNName: "全美股市 ETF", Name: "Vanguard Total Stock Market ETF", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"quanmei", "全美"}},
	{Symbol: "VT", CNName: "全球股市 ETF", Name: "Vanguard Total World Stock ETF", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"quanqiu", "全球"}},
	{Symbol: "DIA", CNName: "道琼斯指数 ETF", Name: "SPDR Dow Jones Industrial", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"daoqiongsi", "dqs", "道指", "道琼斯"}},
	{Symbol: "IWM", CNName: "罗素2000 小盘 ETF", Name: "iShares Russell 2000 ETF", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"luosu", "ls2000", "罗素", "小盘股"}},
	{Symbol: "SCHD", CNName: "红利股息 ETF (嘉信)", Name: "Schwab U.S. Dividend Equity ETF", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"hongli", "guxi", "红利", "高股息", "股息"}},
	{Symbol: "VYM", CNName: "高股息 ETF (先锋)", Name: "Vanguard High Dividend Yield ETF", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"guxi", "高股息"}},
	{Symbol: "JEPI", CNName: "摩根大通备兑高息 ETF", Name: "JPMorgan Equity Premium Income", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"yuepeixi", "月配息", "高息"}},
	{Symbol: "JEPQ", CNName: "纳指备兑高息 ETF", Name: "JPMorgan Nasdaq Equity Premium", AssetType: "ETF", Exchange: "NASDAQ", Aliases: []string{"yuepeixi", "纳指高息"}},
	{Symbol: "SGOV", CNName: "0-3月超短美债 ETF", Name: "iShares 0-3 Month Treasury Bond", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"duanzhai", "meizhai", "短债", "美债", "国债", "现金"}},
	{Symbol: "BIL", CNName: "1-3月短期美债 ETF", Name: "SPDR Bloomberg 1-3 Month T-Bill", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"duanzhai", "短债", "美债"}},
	{Symbol: "TLT", CNName: "20年期以上长债 ETF", Name: "iShares 20+ Year Treasury Bond", AssetType: "ETF", Exchange: "NASDAQ", Aliases: []string{"changzhai", "meizhai", "长债", "美债", "国债"}},
	{Symbol: "BND", CNName: "美国综合债券 ETF", Name: "Vanguard Total Bond Market ETF", AssetType: "ETF", Exchange: "NASDAQ", Aliases: []string{"zhaiquan", "债券"}},
	{Symbol: "GLD", CNName: "黄金 ETF (SPDR)", Name: "SPDR Gold Shares", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"huangjin", "hj", "黄金", "gold"}},
	{Symbol: "IAU", CNName: "黄金 ETF (安硕)", Name: "iShares Gold Trust", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"huangjin", "hj", "黄金"}},
	{Symbol: "SLV", CNName: "白银 ETF", Name: "iShares Silver Trust", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"baiyin", "by", "白银", "silver"}},
	{Symbol: "USO", CNName: "原油 ETF", Name: "United States Oil Fund", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"yuanyou", "yy", "原油", "石油"}},
	{Symbol: "IBIT", CNName: "贝莱德比特币 ETF", Name: "iShares Bitcoin Trust", AssetType: "ETF", Exchange: "NASDAQ", Aliases: []string{"bitebi", "btb", "btc", "比特币", "bitcoin"}},
	{Symbol: "FBTC", CNName: "富达比特币 ETF", Name: "Fidelity Wise Origin Bitcoin", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"bitebi", "btc", "比特币"}},
	{Symbol: "ETHA", CNName: "贝莱德以太坊 ETF", Name: "iShares Ethereum Trust", AssetType: "ETF", Exchange: "NASDAQ", Aliases: []string{"yitaifang", "eth", "以太坊"}},
	{Symbol: "KWEB", CNName: "中概互联网 ETF", Name: "KraneShares CSI China Internet", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"zhonggai", "zghl", "中概", "中概互联"}},
	{Symbol: "FXI", CNName: "中国大盘股 ETF", Name: "iShares China Large-Cap ETF", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"zhongguodapan", "中国大盘"}},
	{Symbol: "YINN", CNName: "三倍做多中国 ETF", Name: "Direxion Daily FTSE China Bull 3X", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"sanbeizhongguo", "3倍做多中国", "做多中国"}},
	{Symbol: "SOXX", CNName: "费城半导体 ETF", Name: "iShares Semiconductor ETF", AssetType: "ETF", Exchange: "NASDAQ", Aliases: []string{"bandaoti", "bdt", "半导体", "芯片"}},
	{Symbol: "SMH", CNName: "VanEck 半导体 ETF", Name: "VanEck Semiconductor ETF", AssetType: "ETF", Exchange: "NASDAQ", Aliases: []string{"bandaoti", "bdt", "半导体", "芯片"}},
	{Symbol: "SOXL", CNName: "三倍做多半导体 ETF", Name: "Direxion Daily Semiconductor Bull 3X", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"sanbeibandaoti", "3倍半导体"}},
	{Symbol: "XLK", CNName: "科技板块 ETF", Name: "Technology Select Sector SPDR", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"keji", "科技"}},
	{Symbol: "XLF", CNName: "金融板块 ETF", Name: "Financial Select Sector SPDR", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"jinrong", "金融"}},
	{Symbol: "XLE", CNName: "能源板块 ETF", Name: "Energy Select Sector SPDR", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"nengyuan", "能源"}},
	{Symbol: "XLV", CNName: "医疗保健 ETF", Name: "Health Care Select Sector SPDR", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"yiliao", "医疗"}},
	{Symbol: "ARKK", CNName: "木头姐创新科技 ETF", Name: "ARK Innovation ETF", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"mutoujie", "木头姐", "方舟"}},
	{Symbol: "VIG", CNName: "股息增长 ETF", Name: "Vanguard Dividend Appreciation", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"guxizengzhang", "股息增长"}},
	{Symbol: "VUG", CNName: "大盘成长 ETF", Name: "Vanguard Growth ETF", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"chengzhang", "成长"}},
	{Symbol: "VNQ", CNName: "美国房地产 REITs ETF", Name: "Vanguard Real Estate ETF", AssetType: "ETF", Exchange: "NYSE", Aliases: []string{"fangdichan", "reits", "房地产"}},
}

var catalogBySymbol map[string]CatalogEntry

func init() {
	catalogBySymbol = make(map[string]CatalogEntry, len(usCatalog))
	for _, e := range usCatalog {
		catalogBySymbol[e.Symbol] = e
	}
}

// USCatalog returns the curated bilingual US stocks & ETFs catalog.
func USCatalog() []CatalogEntry {
	return usCatalog
}

// LookupCatalogEntry returns curated bilingual metadata for a US symbol if present.
func LookupCatalogEntry(symbol string) (CatalogEntry, bool) {
	e, ok := catalogBySymbol[strings.ToUpper(strings.TrimSpace(symbol))]
	return e, ok
}

// IsKnownCatalogSymbol reports whether symbol exists in the curated US stock/ETF catalog.
func IsKnownCatalogSymbol(symbol string) bool {
	_, ok := LookupCatalogEntry(symbol)
	return ok
}

// ContainsCJK reports whether s contains any Han/CJK ideograph rune.
func ContainsCJK(s string) bool {
	for _, r := range s {
		if unicode.Is(unicode.Han, r) {
			return true
		}
	}
	return false
}

// ScoreSymbolMatch scores a query against symbol, Chinese name, English name, and aliases
// using exact, prefix, substring, multi-token, ordered subsequence, and Levenshtein edit-distance fuzzy matching.
func ScoreSymbolMatch(query, symbol, cnName, enName string, aliases []string) int {
	q := strings.ToLower(strings.TrimSpace(query))
	if q == "" {
		return 0
	}
	sym := strings.ToLower(strings.TrimSpace(symbol))
	cn := strings.ToLower(strings.TrimSpace(cnName))
	en := strings.ToLower(strings.TrimSpace(enName))
	qCompact := stripSeparators(q)
	symCompact := stripSeparators(sym)

	best := 0
	set := func(v int) {
		if v > best {
			best = v
		}
	}

	// 1. Exact matches
	if q == sym || (qCompact != "" && qCompact == symCompact) {
		return 1000
	}
	if cn != "" && q == cn {
		set(960)
	}
	if en != "" && q == en {
		set(930)
	}
	for _, al := range aliases {
		a := strings.ToLower(strings.TrimSpace(al))
		if a == "" {
			continue
		}
		if q == a {
			set(940)
		} else if strings.HasPrefix(a, q) {
			set(860 - minScorePenalty(len([]rune(a))-len([]rune(q)), 40))
		} else if strings.Contains(a, q) {
			set(790)
		}
	}

	// 2. Prefix & Substring matches
	if sym != "" && strings.HasPrefix(sym, q) {
		set(890 - minScorePenalty(len(sym)-len(q), 40))
	}
	if cn != "" {
		if strings.HasPrefix(cn, q) {
			set(880 - minScorePenalty(len([]rune(cn))-len([]rune(q)), 30))
		} else if strings.Contains(cn, q) {
			set(820)
		}
	}
	if en != "" {
		if strings.HasPrefix(en, q) {
			set(810)
		} else if wordPrefixMatch(en, q) {
			set(780)
		} else if strings.Contains(en, q) {
			set(740)
		}
	}
	if sym != "" && len(q) >= 2 && strings.Contains(sym, q) {
		set(760)
	}

	// 3. Multi-token match (e.g. "标普 500", "中概 互联", "apple inc")
	if tokens := strings.Fields(q); len(tokens) > 1 {
		corpus := strings.Join(append([]string{sym, cn, en}, aliases...), " ")
		corpus = strings.ToLower(corpus)
		allHit := true
		for _, tok := range tokens {
			if !strings.Contains(corpus, tok) {
				allHit = false
				break
			}
		}
		if allHit {
			set(800)
		}
	}

	// Steps 4 (max 700) and 5 (max 680) cannot beat an already-higher match score.
	if best >= 700 {
		return best
	}

	// 4. Ordered subsequence fuzzy match (e.g. "爱艺" -> "爱奇艺", "nvd" -> "nvda", "aqy" -> "aiqiyi")
	qRunes := []rune(qCompact)
	if len(qRunes) >= 2 {
		if sub := subsequenceScore(qRunes, []rune(symCompact)); sub > 0 {
			set(580 + sub)
		}
		if cn != "" {
			if sub := subsequenceScore(qRunes, []rune(stripSeparators(cn))); sub > 0 {
				set(600 + sub)
			}
		}
		for _, al := range aliases {
			if sub := subsequenceScore(qRunes, []rune(stripSeparators(strings.ToLower(al)))); sub > 0 {
				set(570 + sub)
			}
		}
		if len(qRunes) >= 3 && en != "" {
			if sub := subsequenceScore(qRunes, []rune(stripSeparators(en))); sub > 0 {
				set(520 + sub/2)
			}
		}
	}

	// Step 5 (Levenshtein) has max possible score 680.
	if best >= 680 {
		return best
	}

	// 5. Levenshtein typo-tolerance match (e.g. "nvida" -> "nvda", "tesal" -> "tsla", "爱期艺" -> "爱奇艺")
	if len(qRunes) >= 3 {
		maxDist := 1
		if len(qRunes) >= 6 {
			maxDist = 2
		}
		checkTypo := func(target string, base int) {
			tRunes := []rune(stripSeparators(strings.ToLower(target)))
			if len(tRunes) < 2 {
				return
			}
			diff := len(qRunes) - len(tRunes)
			if diff < 0 {
				diff = -diff
			}
			if diff > maxDist {
				return
			}
			d := levenshteinRunes(qRunes, tRunes, maxDist)
			if d <= maxDist {
				set(base - d*70)
			}
		}
		checkTypo(sym, 670)
		if cn != "" {
			checkTypo(cn, 680)
		}
		for _, al := range aliases {
			checkTypo(al, 650)
		}
		for _, w := range strings.FieldsFunc(en, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }) {
			if len([]rune(w)) >= 3 {
				checkTypo(w, 610)
			}
		}
	}

	return best
}

// SortSearchResults orders results by Score DESC, InPortfolio DESC, Symbol ASC.
func SortSearchResults(items []SearchResult) {
	sort.Slice(items, func(i, j int) bool {
		if items[i].Score != items[j].Score {
			return items[i].Score > items[j].Score
		}
		if items[i].InPortfolio != items[j].InPortfolio {
			return items[i].InPortfolio
		}
		return items[i].Symbol < items[j].Symbol
	})
}

func stripSeparators(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if unicode.IsSpace(r) || r == '.' || r == '-' || r == '_' || r == '/' || r == ',' {
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

func wordPrefixMatch(text, q string) bool {
	for _, w := range strings.FieldsFunc(text, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }) {
		if strings.HasPrefix(w, q) {
			return true
		}
	}
	return false
}

// subsequenceScore returns 1..100 when needle is an ordered subsequence of haystack, else 0.
func subsequenceScore(needle, haystack []rune) int {
	if len(needle) == 0 || len(needle) > len(haystack) {
		return 0
	}
	ni := 0
	firstHit := -1
	lastHit := -1
	for hi, r := range haystack {
		if r == needle[ni] {
			if firstHit < 0 {
				firstHit = hi
			}
			lastHit = hi
			ni++
			if ni == len(needle) {
				break
			}
		}
	}
	if ni < len(needle) {
		return 0
	}
	span := lastHit - firstHit + 1
	// Guard against overly sparse accidental subsequence matches in long English names
	if span > len(needle)*3+2 {
		return 0
	}
	compactness := (len(needle) * 100) / span
	if firstHit == 0 {
		compactness += 15
	}
	if compactness > 100 {
		compactness = 100
	}
	return compactness
}

// damerauLevenshteinRunes computes Optimal String Alignment (Damerau-Levenshtein) distance,
// treating adjacent character transpositions (e.g. "tesal" <-> "tesla") as edit distance 1.
func levenshteinRunes(a, b []rune, maxDist int) int {
	la, lb := len(a), len(b)
	if la == 0 {
		return lb
	}
	if lb == 0 {
		return la
	}
	// Use stack-allocated DP rows for typical ticker/name lengths (<=63 runes) to avoid 3 heap allocs per comparison.
	var prev2Buf, prevBuf, currBuf [64]int
	var prev2, prev, curr []int
	if lb+1 <= len(prevBuf) {
		prev2 = prev2Buf[:lb+1]
		prev = prevBuf[:lb+1]
		curr = currBuf[:lb+1]
	} else {
		prev2 = make([]int, lb+1)
		prev = make([]int, lb+1)
		curr = make([]int, lb+1)
	}
	for j := 0; j <= lb; j++ {
		prev[j] = j
	}
	for i := 1; i <= la; i++ {
		curr[0] = i
		rowMin := curr[0]
		for j := 1; j <= lb; j++ {
			cost := 1
			if a[i-1] == b[j-1] {
				cost = 0
			}
			v := prev[j] + 1
			if ins := curr[j-1] + 1; ins < v {
				v = ins
			}
			if sub := prev[j-1] + cost; sub < v {
				v = sub
			}
			if i > 1 && j > 1 && a[i-1] == b[j-2] && a[i-2] == b[j-1] {
				if trans := prev2[j-2] + 1; trans < v {
					v = trans
				}
			}
			curr[j] = v
			if v < rowMin {
				rowMin = v
			}
		}
		if rowMin > maxDist {
			return maxDist + 1
		}
		prev2, prev, curr = prev, curr, prev2
	}
	return prev[lb]
}

func minScorePenalty(v, capVal int) int {
	if v < 0 {
		return 0
	}
	if v > capVal {
		return capVal
	}
	return v
}

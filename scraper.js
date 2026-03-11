const axios = require('axios');
const cheerio = require('cheerio');
const fs = require('fs');
const path = require('path');

// Configuración
const CONFIG_PATH = path.join(__dirname, 'data', 'config.json');
const DB_PATH = path.join(__dirname, 'data', 'historico.json');
const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN;
const CHAT_ID = process.env.CHAT_ID;

// Tu fórmula GEM v4.0 adaptada
function calcularEV(preciosMKM, metodo = 'credit') {
    const lambda = metodo === 'credit' ? 
        { bulk: 0.15, mid: 0.65, chase: 0.75 } : 
        { bulk: 0.10, mid: 0.50, chase: 0.60 };

    let evTotal = 0;
    preciosMKM.forEach(precio => {
        if (precio < 1.00) evTotal += lambda.bulk;
        else if (precio < 10.00) evTotal += (precio * lambda.mid);
        else evTotal += (precio * lambda.chase);
    });
    return evTotal;
}

// Obtener EV desde Scryfall
async function obtenerEVSeryfall(setCode) {
    try {
        const res = await axios.get(`https://api.scryfall.com/cards/search?q=set:${setCode}+is:booster`);
        const precios = res.data.data.map(c => parseFloat(c.prices.eur || 0)).filter(p => p > 0);
        const evSet = calcularEV(precios, 'credit');
        // EV aproximado por caja (simplificación: EV del set ajustado por rareza)
        return parseFloat((evSet / (precios.length / 36)).toFixed(2)); 
    } catch (e) {
        console.error(`Error Scryfall para ${setCode}:`, e.message);
        return 0;
    }
}

// Scraper principal
async function run() {
    const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
    const db = JSON.parse(fs.readFileSync(DB_PATH, 'utf-8'));
    const timestamp = new Date().toISOString();

    for (const item of config) {
        try {
            // 1. Scraping de la tienda
            const res = await axios.get(item.url, {
                headers: { 'User-Agent': 'Mozilla/5.0' }
            });
            const $ = cheerio.load(res.data);
            
            let precioCaja = 0;
            let envio = 0;

            // Lógica por tienda (Debes ajustar los selectores CSS reales)
            if (item.tienda === 'games-island') {
                const precioTexto = $('.price--content').first().text() || "115,00"; // Fallback demo
                precioCaja = parseFloat(precioTexto.replace(',', '.').replace(/[^\d.-]/g, ''));
                envio = 15.00;
            } else if (item.tienda === 'manavortex') {
                precioCaja = 110.00; // Aquí pondrías el selector de ManaVortex
                envio = 6.00;
            } else if (item.tienda === 'lichcards') {
                precioCaja = 105.00; // Aquí pondrías el selector de Lichcards
                envio = precioCaja >= 50 ? 0 : 8.00;
            }

            // 2. Cálculos
            const precioSobre = parseFloat((precioCaja / item.sobres).toFixed(2));
            const evCaja = await obtenerEVSeryfall(item.setCode);

            // 3. Evaluar Alarma (EV adecuado y precio sobre <= 3.33)
            if (precioSobre <= 3.33 && evCaja >= precioCaja) {
                const msj = `🚨 [ALERTA MTG]\n\nProducto: ${item.nombre}\nCaja: ${precioCaja}€\nSobre: ${precioSobre}€\nEV: ${evCaja}€\nLink: ${item.url}`;
                if (TELEGRAM_TOKEN && CHAT_ID) {
                    await axios.post(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`, {
                        chat_id: CHAT_ID, text: msj
                    });
                }
                console.log("¡Alarma disparada para", item.sku, "!");
            }

            // 4. Guardar en DB
            db.push({
                fecha: timestamp,
                sku: item.sku,
                nombre: item.nombre,
                precioSobre: precioSobre,
                precioCaja: precioCaja,
                ev: evCaja,
                envio: envio,
                link: item.url
            });

        } catch (err) {
            console.error(`Error procesando ${item.sku}:`, err.message);
        }
    }

    // Mantener solo los últimos 100 registros para no saturar el archivo
    const dbLimpia = db.slice(-100);
    fs.writeFileSync(DB_PATH, JSON.stringify(dbLimpia, null, 2));
    console.log("Scraping finalizado y DB actualizada.");
}

run();
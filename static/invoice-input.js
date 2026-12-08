export function invoiceAmount(hours, rate) {
  const decimal = (value, label) => {
    const text = String(value ?? '').trim();
    if (!/^\d{1,5}(?:\.\d{1,2})?$/.test(text)) throw new Error(`${label} must be a positive number with up to two decimal places.`);
    const [whole, fraction = ''] = text.split('.');
    const units = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
    if (units < 1 || units > 1000000) throw new Error(`${label} must be between 0.01 and 10,000.`);
    return units;
  };
  const hoursHundredths = decimal(hours, 'Hours');
  const hourlyRate = decimal(rate, 'Hourly rate');
  const amount = Math.round(hoursHundredths * hourlyRate / 100);
  if (amount < 50 || amount > 99999999) throw new Error('The invoice total must be between $0.50 and $999,999.99.');
  return { hoursHundredths, hourlyRate, amount };
}

export function invoiceInput(body) {
  const allowed = ['requestId', 'description', 'hours', 'rate', 'clientName', 'clientEmail'];
  if (Object.keys(body).some(key => !allowed.includes(key))) throw new Error('Unsupported invoice fields.');
  if (typeof body.requestId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(body.requestId)) throw new Error('A valid request reference is required. Reload the page and try again.');
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  if (!description || description.length > 500) throw new Error('Describe the work in 1–500 characters.');
  for (const key of ['clientName', 'clientEmail']) if (body[key] !== undefined && typeof body[key] !== 'string') throw new Error('Client details must be text.');
  const clientName = (body.clientName || '').trim();
  const clientEmail = (body.clientEmail || '').trim();
  if (clientName.length > 200 || /[\r\n\x00-\x1f]/.test(clientName)) throw new Error('Enter a client name of up to 200 characters.');
  if (clientEmail.length > 254 || (clientEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clientEmail))) throw new Error('Enter a valid client email address or leave it blank.');
  return { requestId: body.requestId.toLowerCase(), description, clientName, clientEmail, ...invoiceAmount(body.hours, body.rate) };
}

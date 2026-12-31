const http = require('node:http');
const { mergeConfig } = require('@vendure/core');
const { createTestEnvironment, testConfig, registerInitializer, PostgresInitializer } = require('@vendure/testing');
const { StripePlugin } = require('/src/audit-deps/node_modules/@vendure-community/stripe-plugin');
const gql = require('graphql-tag');
const Stripe = require('/src/audit-deps/node_modules/stripe');

registerInitializer('postgres', new PostgresInitializer());
const config = mergeConfig(testConfig, {
  apiOptions: { port: 3050 },
  dbConnectionOptions: { type: 'postgres', host: 'db', port: 5432, username: 'audit', password: 'synthetic', database: 'postgres', synchronize: true },
  plugins: [StripePlugin.init({})],
});
const {server, shopClient, adminClient} = createTestEnvironment(config);
const initialData = {
  defaultLanguage: 'en', defaultZone: 'Europe',
  taxRates: [{name:'Standard Tax', percentage:20}],
  shippingMethods: [{name:'Standard Shipping', price:500}],
  paymentMethods: [{name:'Stripe', handler:{code:'stripe',arguments:[
    {name:'apiKey',value:process.env.STRIPE_SECRET_KEY || 'sk_test_synthetic'}, {name:'webhookSecret',value:'whsec_synthetic'}
  ]}}],
  countries: [{name:'United States',code:'US',zone:'Europe'}], collections: [],
};
let intent;
let ready = false;
async function checkout() {
  await shopClient.query(gql`mutation { addItemToOrder(productVariantId:"T_1", quantity:1) { ... on Order { id } ... on ErrorResult { message } } }`);
  await shopClient.query(gql`mutation { setCustomerForOrder(input:{firstName:"Audit",lastName:"Test",emailAddress:"audit@example.invalid"}) { ... on Order { id } ... on ErrorResult { message } } }`);
  await shopClient.query(gql`mutation { setOrderShippingAddress(input:{fullName:"Audit Test",streetLine1:"1 Test Street",city:"Test",postalCode:"12345",countryCode:"US"}) { ... on Order { id } ... on ErrorResult { message } } }`);
  const {eligibleShippingMethods} = await shopClient.query(gql`query { eligibleShippingMethods { id } }`);
  await shopClient.query(gql`mutation ($id:[ID!]!) { setOrderShippingMethod(shippingMethodId:$id) { ... on Order { id } ... on ErrorResult { message } } }`, {id:[eligibleShippingMethods[0].id]});
  const state = await shopClient.query(gql`mutation { transitionOrderToState(state:"ArrangingPayment") { ... on Order { id totalWithTax } ... on ErrorResult { message } } }`);
  return state.transitionOrderToState;
}
http.createServer(async (req,res) => {
  res.setHeader('content-type','application/json');
  try {
    if(req.url==='/ready') { res.statusCode=ready?200:503; return res.end(JSON.stringify({ready})); }
    if(req.url==='/checkout') return res.end(JSON.stringify(await checkout()));
    if(req.url==='/intent') {
      const result = await shopClient.query(gql`mutation { createStripePaymentIntent }`);
      intent = result.createStripePaymentIntent.split('_secret_')[0];
      return res.end(JSON.stringify({intent}));
    }
    if(req.url.startsWith('/status/')) {
      await adminClient.asSuperAdmin();
      const id = req.url.slice(8);
      const result = await adminClient.query(gql`query ($id: ID!) { order(id:$id) { id state payments { state transactionId } } }`,{id});
      return res.end(JSON.stringify(result.order));
    }
    if(req.url==='/notify') {
      const stripe = new Stripe(process.env.STRIPE_SECRET_KEY || 'sk_test_synthetic');
      const payment = await stripe.paymentIntents.retrieve(intent);
      const payload = JSON.stringify({id:'evt_audit',type:'payment_intent.succeeded',data:{object:payment}});
      const signature = stripe.webhooks.generateTestHeaderString({payload,secret:'whsec_synthetic'});
      const r = await fetch('http://localhost:3050/payments/stripe',{method:'POST',headers:{'content-type':'application/json','stripe-signature':signature},body:payload});
      return res.end(JSON.stringify({status:r.status,body:await r.text()}));
    }
    res.statusCode=404;res.end('{}');
  } catch(e) {res.statusCode=500;res.end(JSON.stringify({error:String(e.message)}));}
}).listen(3001,'0.0.0.0',async()=>{
  try {
    await server.init({initialData,productsCsvPath:'/src/packages/core/e2e/fixtures/e2e-products-minimal.csv',customerCount:0,logging:false});
    ready = true; console.log('audit server ready');
  } catch(e) {console.error(e);process.exit(1);}
});

import assert from 'node:assert/strict'
import {chromium,webkit} from '../../../wallets/vase-web/node_modules/playwright/index.mjs'
import {injectGuestAttribute} from '../edge/member-edge.mjs'
const base=process.env.LOTUS_SITE_URL ?? process.argv[2] ?? "http://127.0.0.1:54649"
const email='citizen@example.test'
const settle=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const heading=(page,name)=>page.getByRole('heading',{name,exact:true})
for(const [engine,type] of Object.entries({chromium,webkit})){
  const browser=await type.launch()
  try {
    const page=await browser.newPage({viewport:{width:320,height:700}})
    const request=page.getByRole('button',{name:'Email me a link',exact:true})
    let posts=0
    let signedIn=false
    let signInPosts=0
    await page.route('**/_nuxt/*.js',async r=>{await settle(700); await r.continue()})
    await page.route('**/assets/lotus-primary.png',async r=>{await settle(800); await r.continue()})
    // The edge marks a page for a visitor without a session; a plain file server does not.
    await page.route('**/citizens/',async r=>{
      const response=await r.fetch()
      await r.fulfill({response,body:injectGuestAttribute(await response.text())})
    })
    await page.route('**/api/member',async r=>{
      assert.ok(signedIn,'Anonymous homepage should not query the account API')
      await r.fulfill({json:{email,subscribed:false}})
    })
    await page.route('**/api/auth/sign-in/email',async r=>{
      assert.deepEqual(r.request().postDataJSON(),{email,password:'a-test-password-in-a-local-fixture'})
      signInPosts++
      signedIn=true
      await r.fulfill({json:{status:true}})
    })
    await page.route('**/api/auth/sign-out',async r=>{
      signedIn=false
      await r.fulfill({json:{status:true}})
    })
    await page.route('**/api/auth/start-enrollment',async r=>{posts++;await settle(350);await r.fulfill({json:{status:true}})})
    await page.route('**/api/auth/enrollment-details',async r=>{await settle(300);await r.fulfill({json:{email}})})
    await page.route('**/api/auth/complete-enrollment', async r=>{assert.equal(r.request().postDataJSON().lotusUpdates,true);await r.fulfill({json:{status:true}})})
    const navigation=page.goto(base+'/citizens/',{waitUntil:'commit'})
    await navigation
    await heading(page,'Sign in to Lotusia Citizens').waitFor()
    // Reading geometry before rendering-blocking styles have loaded only measures
    // unpainted HTML. Use the first styled animation frame as the baseline.
    await page.waitForFunction(()=>document.querySelector('#site-masthead .bar') && getComputedStyle(document.querySelector('#site-masthead .bar')).display==='flex')
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)))
    const initial=(await heading(page,'Sign in to Lotusia Citizens').boundingBox()).y
    await page.waitForLoadState('load')
    assert.equal((await heading(page,'Sign in to Lotusia Citizens').boundingBox()).y,initial)
    assert.equal(await page.locator('.session-status').evaluate(x=>x.getBoundingClientRect().height).catch(()=>0)<=1,true)
    // Password help is one link beside the field, and still there after the other ways in.
    const forgot=page.getByRole('button',{name:'Forgot your password?',exact:true})
    assert.equal(await forgot.count(),1)
    assert.equal(await page.getByText('Need help signing in?').count(),0)
    await page.getByRole('tab',{name:'Create account',exact:true}).click()
    await page.getByRole('tab',{name:'Sign in',exact:true}).click()
    await forgot.click()
    await heading(page,'Reset your password').waitFor()
    await page.getByRole('button',{name:'Back to sign in'}).click()
    await forgot.waitFor()
    await page.getByRole('tab',{name:'Create account',exact:true}).click()
    await heading(page,'Create an account').waitFor()
    await page.getByRole('form',{name:'Create an account'}).getByLabel('Email address').fill(email)
    await request.dblclick()
    await heading(page,'Check your inbox').waitFor()
    assert.equal(posts,1)
    assert.equal(await request.count(),0)
    await page.getByRole('button',{name:'Use a different email'}).click()
    await page.getByRole('form',{name:'Create an account'}).getByLabel('Email address').fill(email)
    await request.click()
    await heading(page,'Check your inbox').waitFor()
    assert.equal(posts,1)
    await page.goto(base+'/citizens/#enroll='+'A'.repeat(43))
    await heading(page,'Choose your password').waitFor()
    const username=page.getByLabel('Account email')
    assert.equal(await username.inputValue(),email)
    assert.equal(await username.getAttribute('readonly'),'')
    assert.equal(await username.getAttribute('autocomplete'),'username')
    const password=page.getByLabel('New password',{exact:true})
    assert.equal(await password.getAttribute('autocomplete'),'new-password')
    const confirmation=page.getByLabel('Confirm new password',{exact:true})
    assert.equal(await confirmation.getAttribute('autocomplete'),'new-password')
    assert.equal(await page.locator('input[type=password]').count(),2)
    const create=page.getByRole('button',{name:'Create account and get updates'})
    await password.fill('a-test-password-in-a-local-fixture')
    await confirmation.fill('another-password-in-a-local-fixture')
    assert.equal(await create.isDisabled(),true,'Passwords that differ cannot be sent')
    await confirmation.fill('a-test-password-in-a-local-fixture')
    await create.click()
    await heading(page,'Sign in to Lotusia Citizens').waitFor()
    await page.setViewportSize({width:1280,height:800})
    const signIn=page.getByRole('form',{name:'Sign in to Lotusia Citizens'})
    assert.equal(await signIn.getByLabel('Email address').inputValue(),email)
    await signIn.getByLabel('Password',{exact:true}).fill('a-test-password-in-a-local-fixture')
    await signIn.getByRole('button',{name:'Sign in with Password',exact:true}).click()
    await page.getByRole('navigation',{name:'Citizens sections'}).waitFor()
    assert.equal(signInPosts,1)
    await page.getByRole('button',{name:'Sign out',exact:true}).click()
    await heading(page,'Sign in to Lotusia Citizens').waitFor()
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await page.close()
    const ctx=await browser.newContext({viewport:{width:1280,height:800}})
    const signed=await ctx.newPage()
    await signed.route('**/citizens/',async r=>{
      const response=await r.fetch()
      await r.fulfill({response,body:(await response.text()).replace(' data-citizens-guest=""','')})
    })
    await signed.route('**/api/member',async r=>{await settle(400);await r.fulfill({json:{email,subscribed:false}})})
    await signed.goto(base+'/citizens/',{waitUntil:'commit'})
    assert.equal(await heading(signed,'Create an account').isVisible(),false)
    const nav=signed.getByRole('navigation',{name:'Citizens sections'})
    await nav.getByRole('link',{name:'Membership'}).click()
    // The member's own card comes first; the card gallery below it shows another.
    await signed.locator('#membership').getByRole('heading',{name:'Lotusia Citizen',exact:true}).first().waitFor()
    assert.equal(await nav.getByRole('link',{name:'Membership'}).getAttribute('aria-current'),'page')
    await nav.getByRole('link',{name:'Email'}).click()
    await heading(signed,'Email preferences').waitFor()
    assert.equal(await heading(signed,'Lotusia Citizen').filter({visible:true}).count(),0)
    await ctx.close()
    console.log(engine+' passed stable guest paint, duplicate prevention, readonly username, and signed-in panel navigation')
  } finally {await browser.close()}
}
